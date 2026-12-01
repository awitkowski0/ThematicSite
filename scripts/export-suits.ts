// Generates suits.generated.json, collections.generated.json, stats.generated.json, and
// recipes.generated.json (the crafting-tree map used by the "click an ingredient" drill-down
// on suit pages) from the Thematic mod's own source data. Never hand-edit the outputs —
// re-run `npm run export` (or `npm run dev` / `npm run build`, which do it for you).
import fs from 'node:fs'
import path from 'node:path'

import {
  ARMORS_REL,
  ASSETS,
  COLLECTIONS_REL,
  GUIDE_ABILITIES_REL,
  GUIDE_SUITS_REL,
  ITEM_TAGS_REL,
  OUT_DATA_DIR,
  findResource,
  listResources,
  listResourcesAll,
  OUT_ITEMS_DIR,
  OUT_SUITS_DIR,
  SITE_ROOT,
  copyIfExists,
  namespaceOf,
  readJson,
  requireSourceExists,
  resolveThematicIcon,
  resolveVanillaIcon,
  sanitizeGuideText,
  stripNamespace,
  titleCase,
} from './lib'
import { ResolvedIngredient, buildRecipeIndex, resolveRecipeById } from './recipes'

requireSourceExists()

// ---------- collections ----------

interface CollectionMeta {
  id: string
  name: string
  description?: string
  importance: number
}

function loadCollections(): Map<string, CollectionMeta> {
  const map = new Map<string, CollectionMeta>()
  for (const { file } of listResources(COLLECTIONS_REL)) {
    const raw = readJson<{ id: string; name: string; description?: string; importance?: number }>(file)
    map.set(raw.id, {
      id: raw.id,
      name: raw.name,
      description: raw.description,
      importance: raw.importance ?? 9999,
    })
  }
  return map
}

// ---------- armors (ArmorCodec, mirroring ArmorCodec.java's defaults + mergeWithParent) ----------

interface RawAbility {
  identifier: string
  keybind: string
  remove: boolean
}

/**
 * What kind of ability this is, from its keybind — the mod's own authoritative signal.
 * Display names carry a "[PASSIVE]"-style prefix too, but that's presentation and doesn't
 * cover every case (e.g. "[VEHICLE]" exists), so key off the data instead.
 */
export type AbilitySlot = 'active' | 'ultimate' | 'passive' | 'equip' | 'cosmetic' | 'utility' | 'unknown'

function slotFromKeybind(keybind: string): AbilitySlot {
  const key = keybind.replace('key.thematic.', '')
  if (key.startsWith('ability_')) return 'active'
  if (key === 'ultimate') return 'ultimate'
  if (key === 'passive') return 'passive'
  if (key === 'equip_item') return 'equip'
  if (key === 'cosmetic') return 'cosmetic'
  if (key === 'utility') return 'utility'
  return 'unknown'
}

interface RawStat {
  identifier: string
  minimum: number
  maximum: number
}

interface RawArmor {
  id: string
  collection: string
  abilities: RawAbility[]
  stats: RawStat[]
  tier: number
  recipe: string
  wip: boolean
  parent: string | null
  template: boolean
  /** As written: undefined when the file doesn't mention a cape (it inherits the parent's). */
  cape?: RawCape
}

// A cape as ArmorCodec reads it (Cape.CODEC), defaults filled in by the reader.
interface RawCape {
  partCount?: number
  height?: number
  width?: number
  thickness?: number
  texture?: string
  shinyTexture?: string
  simulation?: { type?: string }
  remove?: boolean
}

// The stats the in-game "Stats Explained" page actually documents, in the order it lists
// them. Anything else in the data (base_regen, base_combat, base_knockbase_resistance) is
// internal tuning that isn't explained to players, so it stays off the site.
const DISPLAY_STATS: { id: string; label: string }[] = [
  { id: 'thematic:base_defense', label: 'Defense' },
  { id: 'thematic:base_utility', label: 'Utility' },
  { id: 'thematic:base_generic_attack', label: 'Attack' },
  { id: 'thematic:base_generic_speed', label: 'Speed' },
]

const DEFAULT_RECIPE = 'thematic:invalid'
const DEFAULT_TIER = 1
const DEFAULT_WIP = true

function loadRawArmors(): Map<string, RawArmor> {
  const map = new Map<string, RawArmor>()
  {
    // armors/<collection>/<id>.json, merged across the engine and every shipped pack.
    for (const { rel, file } of listResources(ARMORS_REL)) {
      const parts = rel.split('/')
      if (parts.length < 2) continue
      const collection = parts[0]
      const id = path.basename(file, '.json')
      const raw = readJson<{
        abilities?: { identifier: string; keybind?: string; remove?: boolean }[]
        stats?: { identifier: string; minimum?: number; maximum?: number }[]
        tier?: number
        'suit-recipe'?: string
        wip?: boolean
        parent?: string
        template?: boolean
        cape?: RawCape
      }>(file)

      if (map.has(id)) {
        console.warn(`[export-suits] duplicate suit id "${id}" — "${file}" overwrites a previous entry`)
      }

      map.set(id, {
        id,
        collection,
        abilities: (raw.abilities ?? []).map((a) => ({ identifier: a.identifier, keybind: a.keybind ?? 'default', remove: a.remove ?? false })),
        stats: (raw.stats ?? []).map((s) => ({ identifier: s.identifier, minimum: s.minimum ?? 0, maximum: s.maximum ?? 0 })),
        tier: raw.tier ?? DEFAULT_TIER,
        recipe: raw['suit-recipe'] ?? DEFAULT_RECIPE,
        wip: raw.wip ?? DEFAULT_WIP,
        parent: raw.parent ? stripNamespace(raw.parent) : null,
        template: raw.template ?? false,
        cape: raw.cape,
      })
    }
  }
  return map
}

interface MergedArmor {
  id: string
  collection: string
  abilities: { id: string; keybind: string }[] // deduped and ordered after add/replace/remove
  stats: RawStat[]
  tier: number
  recipe: string
  wip: boolean
  template: boolean
  /** The cape object after the parent chain (whole object, child's wins), or undefined for none. */
  cape?: RawCape
}

// Faithful port of ArmorCodec.mergeWithParent (ArmorCodec.java) for the fields the site needs.
function resolveMerged(id: string, raw: Map<string, RawArmor>, cache: Map<string, MergedArmor>, chain: Set<string> = new Set()): MergedArmor {
  const cached = cache.get(id)
  if (cached) return cached

  const self = raw.get(id)
  if (!self) throw new Error(`armor "${id}" is referenced as a parent but has no JSON file`)

  if (chain.has(id)) {
    throw new Error(`circular "parent" chain detected involving "${id}"`)
  }

  if (!self.parent) {
    const merged: MergedArmor = {
      id,
      collection: self.collection,
      abilities: self.abilities.filter((a) => !a.remove).map((a) => ({ id: a.identifier, keybind: a.keybind })),
      stats: self.stats,
      tier: self.tier,
      recipe: self.recipe,
      wip: self.wip,
      template: self.template,
      cape: self.cape,
    }
    cache.set(id, merged)
    return merged
  }

  const parentMerged = resolveMerged(self.parent, raw, cache, new Set(chain).add(id))

  const abilities = [...parentMerged.abilities]
  for (const ability of self.abilities) {
    const existingIndex = abilities.findIndex((a) => a.id === ability.identifier)
    if (existingIndex !== -1) abilities.splice(existingIndex, 1)
    if (!ability.remove) abilities.push({ id: ability.identifier, keybind: ability.keybind })
  }

  // Same rule ArmorCodec.mergeWithParent uses for stats: start from the parent's, then let
  // any stat the child declares replace the parent's entry with that identifier.
  const stats = [...parentMerged.stats]
  for (const stat of self.stats) {
    const existingIndex = stats.findIndex((s) => s.identifier === stat.identifier)
    if (existingIndex !== -1) stats.splice(existingIndex, 1)
    stats.push(stat)
  }

  const merged: MergedArmor = {
    id,
    collection: self.collection,
    abilities,
    stats,
    tier: self.tier === DEFAULT_TIER ? parentMerged.tier : self.tier,
    recipe: self.recipe === DEFAULT_RECIPE ? parentMerged.recipe : self.recipe,
    wip: self.wip === DEFAULT_WIP ? parentMerged.wip : self.wip,
    template: self.template, // NOT inherited — ArmorCodec.mergeWithParent keeps the child's own value
    cape: self.cape ?? parentMerged.cape, // ParentResolver's childOrParent: the whole object
  }
  cache.set(id, merged)
  return merged
}

// ---------- guide + lang (display names + ability descriptions) ----------

function loadSuitNames(): Map<string, string> {
  const map = new Map<string, string>()
  // Display names come from the lang files (item.thematic.<id>), merged across the engine and the
  // shipped packs; a suit's guide entry, below, takes precedence where it has one.
  for (const { file } of listResourcesAll(`${ASSETS}/lang`)) {
    if (path.basename(file) !== 'en_us.json') continue
    for (const [key, value] of Object.entries(readJson<Record<string, unknown>>(file))) {
      if (key.startsWith('item.thematic.') && typeof value === 'string') map.set(key.slice('item.thematic.'.length), value)
    }
  }
  for (const { file } of listResources(GUIDE_SUITS_REL)) {
    const raw = readJson<{ name: string; icon?: string }>(file)
    if (!raw.icon) continue
    map.set(stripNamespace(raw.icon), raw.name)
  }
  return map
}

// The starter suits are ids like "alext9" = Alex, tier 9. Title-casing those yields a
// meaningless "Alext9", so name them properly. Matching the four known starter characters
// explicitly rather than a generic <name>t<number> pattern, which would mangle unrelated
// ids (e.g. x_men's "beast1" -> "Beas" tier 1).
const STARTER_BASES = ['alex', 'steve', 'toby', 'herobrine']

function starterDisplayName(id: string): string | undefined {
  for (const base of STARTER_BASES) {
    const match = new RegExp(`^${base}t(\\d+)$`).exec(id)
    if (match) return `${titleCase(base)} (Tier ${match[1]})`
  }
  return undefined
}

function loadAbilityInfo(): Map<string, { name: string; description?: string }> {
  const map = new Map<string, { name: string; description?: string }>()
  for (const { file } of listResources(GUIDE_ABILITIES_REL)) {
    const id = path.basename(file, '.json')
    const raw = readJson<{ name: string; pages?: unknown[] }>(file)
    const rawDescription = raw.pages?.find((p): p is string => typeof p === 'string')
    map.set(id, { name: raw.name, description: rawDescription ? sanitizeGuideText(rawDescription) : undefined })
  }
  return map
}

// ---------- item tags ----------

/**
 * Recipes can accept "any item in this tag" (e.g. `#thematic:fibers`). Load the tag files
 * so the site can name the actual options instead of saying "any item from this group".
 */
function loadItemTags(): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const { file } of listResources(ITEM_TAGS_REL)) {
    const raw = readJson<{ values?: (string | { id?: string })[] }>(file)
    const values = (raw.values ?? [])
      .map((v) => (typeof v === 'string' ? v : v.id))
      .filter((v): v is string => typeof v === 'string' && !v.startsWith('#'))
    if (values.length > 0) map.set(`thematic:${path.basename(file, '.json')}`, values)
  }
  return map
}

let itemTags = new Map<string, string[]>()

// ---------- recipes (top-level suit recipe + the recursive crafting-tree map) ----------

export interface RecipeIngredient {
  id: string
  name: string
  count: number
  /** For a tag ingredient: the actual items that satisfy it. */
  options?: string[]
  iconPath?: string
  isSuit?: boolean // full other suit used as a component — link to /suits/$id, don't expand
}

export interface RecipeNode {
  id: string
  name: string
  iconPath?: string
  ingredients: RecipeIngredient[]
}

function makeIngredient(resolved: ResolvedIngredient, releasedSuitIds: Set<string>): RecipeIngredient {
  // `#thematic:charred_logs` means "any item in this tag" — name it that way and don't try
  // to look up an icon or a recipe for a tag.
  if (resolved.id.startsWith('#')) {
    const tag = resolved.id.slice(1)
    const members = (itemTags.get(tag) ?? []).map((m) => titleCase(stripNamespace(m)))
    return {
      id: resolved.id,
      name: `Any ${titleCase(stripNamespace(tag))}`.replace(/s$/, ''),
      count: resolved.count,
      ...(members.length > 0 ? { options: members } : {}),
    }
  }
  const bareId = stripNamespace(resolved.id)
  const isThematic = namespaceOf(resolved.id) === 'thematic'
  const isSuit = isThematic && releasedSuitIds.has(bareId)
  const iconPath = isSuit ? undefined : isThematic ? resolveThematicIcon(bareId) : resolveVanillaIcon(bareId)
  return {
    id: resolved.id,
    name: titleCase(bareId),
    count: resolved.count,
    ...(iconPath ? { iconPath } : {}),
    ...(isSuit ? { isSuit: true } : {}),
  }
}

function resolveTopRecipe(recipeIdentifier: string, releasedSuitIds: Set<string>): RecipeIngredient[] | undefined {
  if (recipeIdentifier === DEFAULT_RECIPE) return undefined
  const ingredients = resolveRecipeById(recipeIdentifier)
  if (!ingredients) return undefined
  return ingredients.map((r) => makeIngredient(r, releasedSuitIds))
}

// Reachability walk from every suit's top-level ingredients, one level of ingredients
// resolved per discovered thematic item — the client recurses further by looking up each
// ingredient's own id in this same flat map. Visited-set doubles as the cycle guard (a real
// cycle exists: thematic:5 <-> thematic:10, the in-game currency bills).
function buildRecipeGraph(
  suits: { recipe?: RecipeIngredient[] }[],
  recipeIndex: Map<string, { ingredients: ResolvedIngredient[] }>,
  releasedSuitIds: Set<string>,
): Record<string, RecipeNode> {
  const nodes: Record<string, RecipeNode> = {}
  const discovered = new Set<string>()
  const queue: string[] = []

  for (const suit of suits) {
    for (const ingredient of suit.recipe ?? []) {
      if (!discovered.has(ingredient.id)) {
        discovered.add(ingredient.id)
        queue.push(ingredient.id)
      }
    }
  }

  while (queue.length > 0) {
    const id = queue.shift()!
    if (namespaceOf(id) !== 'thematic') continue // vanilla items are always leaves here
    const bareId = stripNamespace(id)
    if (releasedSuitIds.has(bareId)) continue // suit-as-ingredient: leaf, links to /suits/$id

    const entry = recipeIndex.get(id)
    if (!entry || entry.ingredients.length === 0) continue // raw/base thematic item, no further recipe

    const ingredients = entry.ingredients.map((r) => makeIngredient(r, releasedSuitIds))
    nodes[id] = { id, name: titleCase(bareId), iconPath: resolveThematicIcon(bareId), ingredients }

    for (const ingredient of entry.ingredients) {
      if (!discovered.has(ingredient.id)) {
        discovered.add(ingredient.id)
        queue.push(ingredient.id)
      }
    }
  }

  return nodes
}

const OUT_GEO_DIR = path.join(SITE_ROOT, 'public/geo')
const OUT_CAPES_DIR = path.join(SITE_ROOT, 'public/capes')

export interface TextureAnimation {
  /** Frame indices into the vertical strip, in play order. */
  frames: number[]
  /** Game ticks (50 ms) per frame. */
  frametime: number
}

// A texture's `.mcmeta` animation as the game plays it: square frames down the strip unless the mcmeta sizes them.
function textureAnimation(png: string | undefined): TextureAnimation | undefined {
  if (!png || !fs.existsSync(`${png}.mcmeta`)) return undefined
  const anim = readJson<{ animation?: { frames?: (number | { index: number })[]; frametime?: number; height?: number } }>(`${png}.mcmeta`).animation
  const size = pngSize(png)
  if (!anim || !size) return undefined
  const count = Math.floor(size[1] / (anim.height ?? size[0]))
  const frames = anim.frames?.map((f) => (typeof f === 'number' ? f : f.index)) ?? [...Array(count).keys()]
  return count > 1 && frames.length > 1 ? { frames, frametime: anim.frametime ?? 1 } : undefined
}

// PNG width/height from the IHDR chunk.
function pngSize(file: string): [number, number] | undefined {
  if (!fs.existsSync(file)) return undefined
  const b = fs.readFileSync(file)
  return b.length >= 24 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : undefined
}

// ---------- main ----------

export function exportSuits() {
  const collections = loadCollections()
  const rawArmors = loadRawArmors()
  const suitNames = loadSuitNames()
  const abilityInfo = loadAbilityInfo()
  const recipeIndex = buildRecipeIndex()
  itemTags = loadItemTags()

  const mergeCache = new Map<string, MergedArmor>()

  fs.rmSync(OUT_SUITS_DIR, { recursive: true, force: true })
  fs.rmSync(OUT_GEO_DIR, { recursive: true, force: true })
  fs.mkdirSync(OUT_ITEMS_DIR, { recursive: true })
  fs.mkdirSync(OUT_DATA_DIR, { recursive: true })

  // Pass 1: every real suit (template excluded, WIP included — WIP suits are still shown
  // on the site behind a toggle, see /suits, mirroring the in-game "Hide Suits" config).
  // This id set is also what "is this recipe ingredient actually a whole other suit"
  // checks against, regardless of that suit's own WIP status.
  const allIds: string[] = []
  for (const id of rawArmors.keys()) {
    const merged = resolveMerged(id, rawArmors, mergeCache)
    if (!merged.template) allIds.push(id)
  }
  const releasedSuitIds = new Set(allIds)

  // Pass 2: build each suit's full record, including its top-level recipe.
  const suits: {
    id: string
    name: string
    collection: string
    collectionName: string
    tier: number
    wip: boolean
    /** Base suit this is an alt of, if any — crafting an alt also consumes the base. */
    parent?: string
    stats: { id: string; label: string; minimum: number; maximum: number }[]
    abilities: { id: string; name: string; slot: AbilitySlot; description?: string }[]
    recipe?: RecipeIngredient[]
    texturePath?: string
    shinyTexturePath?: string
    /** Bedrock geo the in-browser figure draws, as the game resolves it. */
    geoPath?: string
    /** Bones the figure leaves out at rest, as the game hides them while no ability is on. */
    hiddenBones?: string[]
    textureAnimation?: TextureAnimation
    shinyTextureAnimation?: TextureAnimation
    cape?: { texturePath: string; shinyTexturePath?: string; width: number; height: number; thickness: number }
  }[] = []
  const geoStats = { own: 0, parent: 0, skinStyle: 0 }
  // Bones an ability draws only while it runs (a toggle's or a timed press's "show" list), by ability id: hidden at rest.
  const showWhileOn = new Map<string, string[]>()
  for (const ext of ['.js', '.json']) {
    for (const { rel, file } of listResources('data/thematic/abilities', ext)) {
      const names = [...fs.readFileSync(file, 'utf8').matchAll(/["']?show["']?\s*:\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/["']([^"']+)["']/g)].map((n) => n[1]))
      if (names.length) showWhileOn.set(path.basename(rel, ext), names)
    }
  }
  // The glider only shows in fast flight.
  const restHidden = (abilityIds: string[]) => [...new Set(['glider', ...abilityIds.flatMap((a) => showWhileOn.get(stripNamespace(a)) ?? [])])]
  const missingTextures: string[] = []
  const geoSource = (rel: string) => findResource(`${ASSETS}/geo/armor/${rel}.geo.json`)
  const geoOut = (rel: string): string | undefined => {
    const src = geoSource(rel)
    if (!src || !fs.existsSync(src)) return undefined
    // minified: the sources are pretty-printed, several times larger over the wire
    const out = path.join(OUT_GEO_DIR, `${rel}.geo.json`)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify(JSON.parse(fs.readFileSync(src, 'utf8'))))
    return `/geo/${rel}.geo.json`
  }
  // Mirrors CharacterModel.resolveGeo: own geo, else an alt whose texture isn't a 128x64 skin atlas wears its parent's, else skin_style.
  const resolveGeoPath = (id: string, parent: string | null, texturePath: string | undefined): string | undefined => {
    const own = geoOut(id)
    if (own) { geoStats.own++; return own }
    if (parent && !(texturePath && pngSize(path.join(OUT_SUITS_DIR, `${id}.png`))?.join('x') === '128x64')) {
      const inherited = geoOut(parent)
      if (inherited) { geoStats.parent++; return inherited }
    }
    geoStats.skinStyle++
    return geoOut('skin_style')
  }
  fs.rmSync(OUT_CAPES_DIR, { recursive: true, force: true })
  // Mirrors Cape.textureFor: the cape's own texture, else textures/cape/<suit>_cape.png after the wearing suit's id.
  const capeTexture = (loc: string | undefined, fallbackId: string): string | undefined => {
    const rel = loc ? stripNamespace(loc).replace(/^textures\//, '') : `cape/${fallbackId}_cape.png`
    const name = path.basename(rel)
    return copyIfExists(findResource(`${ASSETS}/textures/${rel}`), path.join(OUT_CAPES_DIR, name)) ? `/capes/${name}` : undefined
  }
  // Mirrors Cape.render's plain hang; a glider-type cape or `remove` draws nothing.
  const resolveCape = (id: string, cape: RawCape | undefined) => {
    if (!cape || cape.remove || cape.simulation?.type === 'glider') return undefined
    const texturePath = capeTexture(cape.texture, id)
    if (!texturePath) return undefined
    const shinyTexturePath = cape.shinyTexture ? capeTexture(cape.shinyTexture, id) : undefined
    return { texturePath, ...(shinyTexturePath ? { shinyTexturePath } : {}), width: cape.width ?? 0.5, height: cape.height ?? 1.5, thickness: cape.thickness ?? 0.1 }
  }
  let missingGuideEntryCount = 0

  // What the release has (owner, 2026-12-01: nobody should learn what is being worked on from the site).
  // THEMATIC_RELEASED_SUITS names a file the host's build writes from the published release jars, one line per
  // suit: "<id>\t<released|wip>\t<ability ids, comma-separated, as the release resolves them>"; kits only in the
  // wip pack are left out of it. Suits not in it (the branch's kits ahead of a release) are not exported at all.
  // A suit takes the release's WIP status; a WIP suit is its model only (what an Uncraftable Ticket shows):
  // no abilities, stats or recipe. A released suit shows only abilities the release gives it.
  const releasedFile = process.env.THEMATIC_RELEASED_SUITS
  const released = releasedFile
    ? new Map(
        fs.readFileSync(releasedFile, 'utf8').split('\n').filter(Boolean).map((l) => {
          const [i, s, a] = l.split('\t')
          return [i, { wip: s === 'wip', abilities: new Set((a ?? '').split(',').filter(Boolean)) }] as const
        }),
      )
    : null
  const withheld: string[] = []
  for (const id of allIds) {
    const merged = mergeCache.get(id)!
    if (released) {
      if (!released.has(id)) {
        withheld.push(id)
        continue
      }
      const rel = released.get(id)!
      merged.wip = rel.wip
      merged.abilities = rel.wip ? [] : merged.abilities.filter((a) => rel.abilities.has(a.id))
      if (rel.wip) {
        merged.stats = []
        merged.recipe = DEFAULT_RECIPE
      }
    }
    const displayName = suitNames.get(id)
    if (!displayName) missingGuideEntryCount++

    const collectionMeta = collections.get(merged.collection)

    let texturePath: string | undefined
    let shinyTexturePath: string | undefined
    if (copyIfExists(findResource(`${ASSETS}/textures/armor/${id}.png`), path.join(OUT_SUITS_DIR, `${id}.png`))) {
      texturePath = `/suits/${id}.png`
    }
    if (copyIfExists(findResource(`${ASSETS}/textures/armor/${id}_shiny.png`), path.join(OUT_SUITS_DIR, `${id}_shiny.png`))) {
      shinyTexturePath = `/suits/${id}_shiny.png`
    }

    if (!texturePath) missingTextures.push(id)
    const geoPath = resolveGeoPath(id, rawArmors.get(id)?.parent ?? null, texturePath)

    suits.push({
      id,
      name: displayName ?? starterDisplayName(id) ?? titleCase(id),
      collection: merged.collection,
      collectionName: collectionMeta?.name ?? titleCase(merged.collection),
      tier: merged.tier,
      wip: merged.wip,
      ...(rawArmors.get(id)?.parent ? { parent: rawArmors.get(id)!.parent! } : {}),
      stats: DISPLAY_STATS.flatMap(({ id: statId, label }) => {
        const stat = merged.stats.find((s) => s.identifier === statId)
        return stat ? [{ id: statId, label, minimum: stat.minimum, maximum: stat.maximum }] : []
      }),
      abilities: merged.abilities.map(({ id: abilityId, keybind }) => ({
        id: abilityId,
        name: abilityInfo.get(abilityId)?.name ?? titleCase(abilityId),
        slot: slotFromKeybind(keybind),
        description: abilityInfo.get(abilityId)?.description,
      })),
      recipe: resolveTopRecipe(merged.recipe, releasedSuitIds),
      texturePath,
      shinyTexturePath,
      geoPath,
      hiddenBones: restHidden(merged.abilities.map((a) => a.id)),
      textureAnimation: textureAnimation(findResource(`${ASSETS}/textures/armor/${id}.png`)),
      shinyTextureAnimation: textureAnimation(findResource(`${ASSETS}/textures/armor/${id}_shiny.png`)),
      cape: resolveCape(id, merged.cape),
    })
  }

  suits.sort((a, b) => a.name.localeCompare(b.name))

  // Derive the collection list from the collections suits ACTUALLY reference (their folder
  // name), not from the collections/*.json files — those two don't always agree. e.g. the
  // armors/justice_league_international/ folder's metadata file declares id
  // "jlinternational", so keying off the metadata id alone silently dropped all 24 of its
  // suits from the site. Falling back to a title-cased folder name guarantees no suit is
  // ever invisible just because its metadata is missing or mismatched.
  const referencedCollectionIds = [...new Set(suits.map((s) => s.collection))]
  const collectionsOut = referencedCollectionIds
    .map((id) => collections.get(id) ?? { id, name: titleCase(id), description: undefined, importance: 9999 })
    .sort((a, b) => a.importance - b.importance || a.name.localeCompare(b.name))

  const unmatched = referencedCollectionIds.filter((id) => !collections.has(id))
  if (unmatched.length > 0) {
    console.warn(
      `[export-suits] ${unmatched.length} collection folder(s) have no matching collections/<folder>.json — ` +
        `using a title-cased folder name instead: ${unmatched.join(', ')}`,
    )
  }

  const recipeGraph = buildRecipeGraph(suits, recipeIndex, releasedSuitIds)

  fs.writeFileSync(path.join(OUT_DATA_DIR, 'suits.generated.json'), JSON.stringify(suits, null, 2))
  fs.writeFileSync(path.join(OUT_DATA_DIR, 'collections.generated.json'), JSON.stringify(collectionsOut, null, 2))
  fs.writeFileSync(path.join(OUT_DATA_DIR, 'recipes.generated.json'), JSON.stringify(recipeGraph, null, 2))
  const releasedCount = suits.filter((s) => !s.wip).length
  // base suits made at a Suit Bench; alt looks, starters, bosses and event suits are not counted
  const craftableCount = suits.filter((s) => {
    const entry = !s.wip && !s.parent && recipeIndex.get(`thematic:${s.id}`)
    return entry && JSON.parse(fs.readFileSync(entry.file, 'utf8')).type === 'thematic:suit_bench'
  }).length
  const releasedCollectionCount = collectionsOut.filter((c) => suits.some((s) => s.collection === c.id && !s.wip)).length
  fs.writeFileSync(
    path.join(OUT_DATA_DIR, 'stats.generated.json'),
    JSON.stringify(
      {
        suitCount: releasedCount,
        craftableCount,
        // Base characters only — alts are versions of these, and 529 overstates the roster.
        characterCount: suits.filter((s) => !s.wip && !s.parent).length,
        collectionCount: releasedCollectionCount,
        generatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )

  console.log(`[export-suits] withheld ${withheld.length} suit(s) not in the release${released ? ` (release list: ${released.size} ids)` : ' (no release list)'}`)
  console.log(`[export-suits] wrote ${suits.length} suits (${releasedCount} released, ${suits.length - releasedCount} WIP) across ${collectionsOut.length} collections`)
  console.log(`[export-suits] crafting-tree map covers ${Object.keys(recipeGraph).length} distinct thematic components`)
  console.log(`[export-suits] geo: ${geoStats.own} own, ${geoStats.parent} parent's, ${geoStats.skinStyle} skin_style; ${missingTextures.length} suit(s) without a texture${missingTextures.length ? `: ${missingTextures.join(', ')}` : ''}`)
  if (missingGuideEntryCount > 0) {
    console.log(`[export-suits] ${missingGuideEntryCount} suit(s) have no display name in the lang files or a guide entry — using title-cased id as their display name`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  exportSuits()
}
