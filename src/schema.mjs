// mapreel story schema: defaults + validation.
// Shared by the browser player and the Node CLI. No dependencies.

export const SCENE_TYPES = {
  title:     { duration: 2.5, required: ['text'],        optional: ['subtitle'] },
  fly:       { duration: 2,   required: ['to'],          optional: ['zoom'] },
  highlight: { duration: 1.2, required: ['countries'],   optional: ['color', 'label', 'labelAt'] },
  route:     { duration: 2,   required: ['from', 'to'],  optional: ['style', 'color', 'label', 'bend'] },
  pin:       { duration: 0.8, required: ['at'],          optional: ['label', 'color'] },
  stat:      { duration: 2.5, required: ['value'],       optional: ['caption', 'color'] },
  caption:   { duration: 2,   required: ['text'],        optional: [] },
  wait:      { duration: 1,   required: [],              optional: [] },
  clear:     { duration: 0.6, required: [],              optional: [] },
};

const COMMON = ['type', 'duration', 'parallel', 'note'];
const STORY_KEYS = ['title', 'theme', 'accent', 'start', 'hold', 'scenes', 'note'];
const THEMES = ['ink', 'paper'];
const ROUTE_STYLES = ['arc', 'geodesic', 'straight'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isColor = (v) => typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
const isLonLat = (v) =>
  Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) &&
  v[0] >= -180 && v[0] <= 180 && v[1] >= -90 && v[1] <= 90;

/**
 * Validate a story object.
 * @param {object} story parsed story.json
 * @param {(code: string) => boolean} [hasCountry] optional lookup for ISO A3 codes / names
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateStory(story, hasCountry) {
  const errors = [];
  const warnings = [];
  if (!story || typeof story !== 'object' || Array.isArray(story)) {
    return { errors: ['story must be a JSON object with a "scenes" array'], warnings };
  }
  for (const k of Object.keys(story)) {
    if (!STORY_KEYS.includes(k)) warnings.push(`unknown top-level key "${k}" (ignored)`);
  }
  if (story.theme !== undefined && !THEMES.includes(story.theme)) {
    errors.push(`"theme" must be one of ${THEMES.map((t) => `"${t}"`).join(', ')}, got ${JSON.stringify(story.theme)}`);
  }
  if (story.accent !== undefined && !isColor(story.accent)) {
    errors.push(`"accent" must be a hex color like "#e63946", got ${JSON.stringify(story.accent)}`);
  }
  if (story.hold !== undefined && !(isNum(story.hold) && story.hold >= 0 && story.hold <= 10)) {
    errors.push(`"hold" must be a number of seconds between 0 and 10`);
  }
  if (story.start !== undefined) {
    const s = story.start;
    if (!s || typeof s !== 'object') errors.push(`"start" must be an object like {"center":[lon,lat],"zoom":1}`);
    else {
      if (s.center !== undefined && !isLonLat(s.center)) errors.push(`"start.center" must be [lon, lat] (lon -180..180, lat -90..90)`);
      if (s.zoom !== undefined && !(isNum(s.zoom) && s.zoom >= 0.5 && s.zoom <= 64)) errors.push(`"start.zoom" must be a number between 0.5 and 64`);
    }
  }
  if (!Array.isArray(story.scenes)) {
    errors.push(`"scenes" must be an array`);
    return { errors, warnings };
  }
  if (story.scenes.length === 0) errors.push(`"scenes" is empty: add at least one scene`);

  story.scenes.forEach((sc, i) => {
    const where = `scenes[${i}]`;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
      errors.push(`${where} must be an object with a "type"`);
      return;
    }
    const spec = SCENE_TYPES[sc.type];
    if (!spec) {
      errors.push(`${where}: unknown type ${JSON.stringify(sc.type)}. Valid types: ${Object.keys(SCENE_TYPES).join(', ')}`);
      return;
    }
    const at = `${where} (${sc.type})`;
    for (const r of spec.required) {
      if (sc[r] === undefined) errors.push(`${at}: missing required field "${r}"`);
    }
    for (const k of Object.keys(sc)) {
      if (!COMMON.includes(k) && !spec.required.includes(k) && !spec.optional.includes(k)) {
        warnings.push(`${at}: unknown field "${k}" (ignored). Allowed: ${[...spec.required, ...spec.optional, 'duration', 'parallel'].join(', ')}`);
      }
    }
    if (sc.duration !== undefined && !(isNum(sc.duration) && sc.duration > 0 && sc.duration <= 60)) {
      errors.push(`${at}: "duration" must be seconds, > 0 and <= 60`);
    }
    if (sc.parallel !== undefined && typeof sc.parallel !== 'boolean') errors.push(`${at}: "parallel" must be true or false`);
    if (sc.parallel === true && i === 0) errors.push(`${at}: the first scene cannot be "parallel"`);
    for (const k of ['color']) {
      if (sc[k] !== undefined && !isColor(sc[k])) errors.push(`${at}: "${k}" must be a hex color like "#e63946", got ${JSON.stringify(sc[k])}`);
    }
    for (const k of ['text', 'subtitle', 'label', 'caption']) {
      if (sc[k] !== undefined && !isStr(sc[k])) errors.push(`${at}: "${k}" must be a non-empty string`);
    }
    switch (sc.type) {
      case 'fly':
        if (sc.to !== undefined && !isLonLat(sc.to)) errors.push(`${at}: "to" must be [lon, lat] (lon -180..180, lat -90..90), got ${JSON.stringify(sc.to)}`);
        if (sc.zoom !== undefined && !(isNum(sc.zoom) && sc.zoom >= 0.5 && sc.zoom <= 64)) errors.push(`${at}: "zoom" must be a number between 0.5 and 64`);
        break;
      case 'highlight':
        if (!Array.isArray(sc.countries) || sc.countries.length === 0 || !sc.countries.every(isStr)) {
          errors.push(`${at}: "countries" must be a non-empty array of ISO A3 codes like ["VNM","THA"]`);
        } else if (hasCountry) {
          for (const c of sc.countries) {
            if (!hasCountry(c)) errors.push(`${at}: unknown country ${JSON.stringify(c)}. Use an ISO 3166-1 alpha-3 code (e.g. "VNM") or a Natural Earth name (e.g. "Kosovo")`);
          }
        }
        if (sc.labelAt !== undefined && !isLonLat(sc.labelAt)) errors.push(`${at}: "labelAt" must be [lon, lat]`);
        break;
      case 'route':
        if (sc.from !== undefined && !isLonLat(sc.from)) errors.push(`${at}: "from" must be [lon, lat] (lon -180..180, lat -90..90), got ${JSON.stringify(sc.from)}`);
        if (sc.to !== undefined && !isLonLat(sc.to)) errors.push(`${at}: "to" must be [lon, lat] (lon -180..180, lat -90..90), got ${JSON.stringify(sc.to)}`);
        if (sc.style !== undefined && !ROUTE_STYLES.includes(sc.style)) errors.push(`${at}: "style" must be one of ${ROUTE_STYLES.join(', ')}`);
        if (sc.bend !== undefined && !(isNum(sc.bend) && Math.abs(sc.bend) <= 1)) errors.push(`${at}: "bend" must be a number between -1 and 1`);
        break;
      case 'pin':
        if (sc.at !== undefined && !isLonLat(sc.at)) errors.push(`${at}: "at" must be [lon, lat] (lon -180..180, lat -90..90), got ${JSON.stringify(sc.at)}`);
        break;
      case 'stat':
        if (sc.value !== undefined && !(isStr(sc.value) || isNum(sc.value))) errors.push(`${at}: "value" must be a string like "48 hours" or a number`);
        break;
    }
  });
  return { errors, warnings };
}

/** Lay scenes out on a timeline. Returns scenes with t0/t1 (seconds) and the total duration. */
export function buildTimeline(story) {
  let cursor = 0;
  let prevStart = 0;
  let end = 0;
  const scenes = story.scenes.map((sc, i) => {
    const dur = sc.duration ?? SCENE_TYPES[sc.type].duration;
    const t0 = sc.parallel ? prevStart : cursor;
    const t1 = t0 + dur;
    prevStart = t0;
    cursor = Math.max(cursor, t1);
    end = Math.max(end, t1);
    return { ...sc, index: i, t0, t1 };
  });
  const hold = story.hold ?? 1;
  return { scenes, duration: end + hold };
}
