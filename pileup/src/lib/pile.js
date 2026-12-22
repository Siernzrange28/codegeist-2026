'use strict';

// Pure, explainable ticket piling using weighted TF-IDF cosine similarity,
// time proximity boost/cut, and average-link (UPGMA) agglomerative clustering.
// Manual keepApart / putTogether corrections always override automatic merges.

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_THRESHOLD = 0.22;
const MIN_PILE_SIZE = 3;
const TIME_BOOST = 1.3;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Words half the desk uses every day. Sharing one of these says nothing about sharing a problem.
const EVERYDAY = new Set([
  'access', 'account', 'app', 'broken', 'change', 'computer', 'connect', 'error', 'help', 'home',
  'issue', 'laptop', 'login', 'new', 'office', 'order', 'password', 'problem', 'request', 'reset',
  'screen', 'set', 'setup', 'slow', 'software', 'system', 'team', 'time', 'today', 'update',
  'user', 'work',
].map(simpleStem));

const STOP_WORDS = new Set([
  // English common words
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an', 'and', 'any',
  'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both',
  'but', 'by', 'can', 'cant', 'cannot', 'could', 'did', 'didnt', 'do', 'does', 'doesnt', 'doing',
  'dont', 'down', 'during', 'each', 'even', 'every', 'few', 'for', 'from', 'further', 'get',
  'gets', 'getting', 'got', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him',
  'his', 'how', 'i', 'if', 'im', 'in', 'into', 'is', 'isnt', 'it', 'its', 'just', 'keep', 'keeps',
  'kept', 'know', 'like', 'made', 'make', 'many', 'may', 'me', 'might', 'mine', 'more', 'most',
  'much', 'my', 'myself', 'need', 'needs', 'needed', 'no', 'nor', 'not', 'now', 'of', 'off', 'on',
  'once', 'one', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own', 'please', 'pls',
  'really', 'right', 'said', 'same', 'see', 'she', 'should', 'since', 'so', 'some', 'someone',
  'something', 'still', 'such', 'take', 'than', 'that', 'thats', 'the', 'their', 'them', 'then',
  'there', 'these', 'they', 'thing', 'this', 'those', 'through', 'to', 'today', 'too', 'try',
  'trying', 'tried', 'under', 'until', 'up', 'us', 'use', 'used', 'using', 'very', 'want', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will', 'with', 'without',
  'wont', 'would', 'yet', 'you', 'your', 'yours',
  // English ticket filler
  'anyone', 'else', 'help', 'hello', 'hey', 'hi', 'issue', 'issues', 'morning', 'afternoon',
  'problem', 'problems', 'report', 'reported', 'reporting', 'request', 'sorry', 'thank', 'thanks',
  'ticket', 'trouble', 'unable', 'work', 'working', 'works', 'wont',
  // Spanish common words & filler
  'al', 'algo', 'algun', 'alguna', 'algunos', 'ante', 'aqui', 'asi', 'aun', 'buen', 'buena',
  'buenas', 'bueno', 'buenos', 'cada', 'como', 'con', 'contra', 'cual', 'cuando', 'de', 'del',
  'desde', 'dias', 'donde', 'dos', 'el', 'ella', 'ellas', 'ellos', 'en', 'entre', 'era', 'es',
  'esa', 'ese', 'eso', 'esta', 'estaba', 'estado', 'estan', 'estas', 'este', 'esto', 'estos',
  'estoy', 'favor', 'fue', 'gracias', 'ha', 'hace', 'hacer', 'hacia', 'han', 'hasta', 'hay',
  'hola', 'hoy', 'la', 'las', 'le', 'les', 'lo', 'los', 'mas', 'me', 'mi', 'mis', 'mismo', 'mucho',
  'muy', 'necesito', 'ni', 'no', 'nos', 'nosotros', 'nuestro', 'o', 'otra', 'otro', 'para', 'pero',
  'poco', 'pode', 'podemos', 'poder', 'por', 'porque', 'problema', 'problemas', 'puede', 'pueden',
  'puedo', 'que', 'quien', 'se', 'sea', 'ser', 'si', 'sin', 'sobre', 'solo', 'somos', 'son', 'soy',
  'su', 'sus', 'tal', 'tampoco', 'tan', 'tengo', 'tiene', 'tienen', 'todo', 'todos', 'tu', 'tus',
  'un', 'una', 'unas', 'uno', 'unos', 'usted', 'ustedes', 'va', 'vamos', 'van', 'vez', 'y', 'ya',
  'ayuda', 'ticket', 'soporte',
]);

const ERROR_PREFIX_WORDS = new Set([
  'error', 'err', 'code', 'codigo', 'status', 'http', 'errno', 'fault', 'exception',
]);

function stripAccents(str) {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function simpleStem(word) {
  if (word.length <= 3) return word;
  // Don't stem tokens containing digits (error codes like e104, err502, 503).
  if (/\d/.test(word)) return word;
  let w = word;
  if (w.length > 5 && w.endsWith('ing')) {
    w = w.slice(0, -3);
    if (w.length > 2 && w[w.length - 1] === w[w.length - 2] && /[bdfglmnprstz]/.test(w[w.length - 1])) {
      w = w.slice(0, -1);
    }
    return w;
  }
  if (w.length > 4 && w.endsWith('ed')) {
    w = w.slice(0, -2);
    if (w.length > 2 && w[w.length - 1] === w[w.length - 2] && /[bdfglmnprstz]/.test(w[w.length - 1])) {
      w = w.slice(0, -1);
    }
    return w;
  }
  if (w.length > 4 && w.endsWith('es') && /(ch|sh|ss|x|z|r|l)es$/.test(w)) {
    return w.slice(0, -2);
  }
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1);
  }
  return w;
}

function isErrorCode(token, prevRawWord) {
  if (!/\d/.test(token)) return false;
  // Mixed letters + digits (e.g. err502, e809, 0x8007, 503a).
  if (/^[a-z]+\d+[a-z\d]*$/.test(token) || /^\d+[a-z]+[a-z\d]*$/.test(token)) {
    return true;
  }
  if (/^0x[0-9a-f]+$/.test(token)) return true;
  // Pure digits: keep only when preceded by an error indicator or HTTP 4xx/5xx.
  if (/^\d{3,5}$/.test(token)) {
    if (prevRawWord && ERROR_PREFIX_WORDS.has(prevRawWord)) return true;
    if (/^[45]\d\d$/.test(token)) return true;
  }
  return false;
}

function tokenize(text) {
  if (!text) return [];
  const clean = stripAccents(String(text).toLowerCase())
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!clean) return [];

  const rawWords = clean.split(/\s+/);
  const tokens = [];
  for (let i = 0; i < rawWords.length; i += 1) {
    const raw = rawWords[i];
    const prev = i > 0 ? rawWords[i - 1] : '';
    if (!raw || raw.length < 2) continue;
    if (/\d/.test(raw)) {
      if (isErrorCode(raw, prev)) {
        tokens.push({ stem: raw, display: raw });
      }
      continue;
    }
    if (STOP_WORDS.has(raw)) continue;
    const stem = simpleStem(raw);
    if (!stem || stem.length < 2 || STOP_WORDS.has(stem)) continue;
    tokens.push({ stem, display: raw });
  }
  return tokens;
}

function buildVectors(tickets) {
  const n = tickets.length;
  const docWeights = [];
  const df = new Map();
  const displayForms = new Map(); // stem -> Map(display -> count)

  for (const ticket of tickets) {
    const tf = new Map();
    const summaryTokens = tokenize(ticket.summary || '');
    const descTokens = tokenize(ticket._description ?? ticket.description ?? ticket.snippet ?? '');

    for (const { stem, display } of summaryTokens) {
      tf.set(stem, (tf.get(stem) || 0) + 3);
      if (!displayForms.has(stem)) displayForms.set(stem, new Map());
      const forms = displayForms.get(stem);
      forms.set(display, (forms.get(display) || 0) + 3);
    }
    for (const { stem, display } of descTokens) {
      tf.set(stem, (tf.get(stem) || 0) + 1);
      if (!displayForms.has(stem)) displayForms.set(stem, new Map());
      const forms = displayForms.get(stem);
      forms.set(display, (forms.get(display) || 0) + 1);
    }

    for (const stem of tf.keys()) {
      df.set(stem, (df.get(stem) || 0) + 1);
    }
    docWeights.push(tf);
  }

  const idf = new Map();
  for (const [stem, count] of df.entries()) {
    idf.set(stem, Math.log((n + 1) / (count + 1)) + 1);
  }

  const vectors = docWeights.map((tf) => {
    const vec = new Map();
    let normSq = 0;
    for (const [stem, rawWeight] of tf.entries()) {
      const plain = EVERYDAY.has(stem) ? 0.3 : 1;
      const weight = plain * (1 + Math.log(rawWeight)) * (idf.get(stem) || 1);
      vec.set(stem, weight);
      normSq += weight * weight;
    }
    return { vec, norm: Math.sqrt(normSq) };
  });

  const bestDisplay = new Map();
  for (const [stem, forms] of displayForms.entries()) {
    let best = stem;
    let bestCount = -1;
    for (const [word, count] of forms.entries()) {
      if (count > bestCount || (count === bestCount && word.length < best.length)) {
        best = word;
        bestCount = count;
      }
    }
    bestDisplay.set(stem, best);
  }

  return { vectors, bestDisplay };
}

function cosine(a, b) {
  if (!a.norm || !b.norm) return 0;
  const [small, large] = a.vec.size <= b.vec.size ? [a.vec, b.vec] : [b.vec, a.vec];
  let dot = 0;
  for (const [term, val] of small.entries()) {
    const other = large.get(term);
    if (other) dot += val * other;
  }
  return dot / (a.norm * b.norm);
}

function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function parseTimeMs(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function buildPileId(keys) {
  const sorted = [...keys].sort();
  let hash = 2166136261;
  const str = sorted.join(',');
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `pile-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function findSharedWords(memberIndices, vectors, bestDisplay, limit = 4) {
  const termStats = new Map(); // stem -> { docs, totalWeight }
  for (const idx of memberIndices) {
    for (const [stem, weight] of vectors[idx].vec.entries()) {
      const entry = termStats.get(stem) || { docs: 0, totalWeight: 0 };
      entry.docs += 1;
      entry.totalWeight += weight;
      termStats.set(stem, entry);
    }
  }
  const ranked = [...termStats.entries()]
    .filter(([, entry]) => entry.docs >= Math.min(2, memberIndices.length))
    .sort((a, b) => {
      if (b[1].docs !== a[1].docs) return b[1].docs - a[1].docs;
      return b[1].totalWeight - a[1].totalWeight;
    });
  return ranked.slice(0, limit).map(([stem]) => bestDisplay.get(stem) || stem);
}

function buildSimilarityMatrix(tickets, vectors, keepApartSet) {
  const n = tickets.length;
  const times = tickets.map((t) => parseTimeMs(t.created));
  const sim = Array.from({ length: n }, () => new Float64Array(n));

  for (let i = 0; i < n; i += 1) {
    sim[i][i] = 1;
    for (let j = i + 1; j < n; j += 1) {
      if (keepApartSet.has(pairKey(tickets[i].key, tickets[j].key))) {
        sim[i][j] = -1;
        sim[j][i] = -1;
        continue;
      }
      const ti = times[i];
      const tj = times[j];
      const delta = ti !== null && tj !== null ? Math.abs(ti - tj) : null;
      if (delta !== null && delta > SEVEN_DAYS_MS) {
        sim[i][j] = 0;
        sim[j][i] = 0;
        continue;
      }
      let score = cosine(vectors[i], vectors[j]);
      if (score > 0 && delta !== null && delta <= SIX_HOURS_MS) {
        score = Math.min(1, score * TIME_BOOST);
      }
      sim[i][j] = score;
      sim[j][i] = score;
    }
  }
  return sim;
}

function pileTickets(tickets, rules = {}, options = {}) {
  if (!Array.isArray(tickets) || tickets.length === 0) return [];
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const minSize = options.minSize ?? MIN_PILE_SIZE;

  const keyToIdx = new Map();
  tickets.forEach((t, i) => keyToIdx.set(t.key, i));

  const keepApartSet = new Set();
  for (const pair of rules.keepApart || []) {
    if (Array.isArray(pair) && pair.length >= 2) {
      for (let i = 0; i < pair.length; i += 1) {
        for (let j = i + 1; j < pair.length; j += 1) {
          keepApartSet.add(pairKey(pair[i], pair[j]));
        }
      }
    }
  }

  const { vectors, bestDisplay } = buildVectors(tickets);
  const sim = buildSimilarityMatrix(tickets, vectors, keepApartSet);

  // Union-find for manual putTogether groups (seeded before automatic merging).
  const parent = tickets.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const manualGroups = new Set();
  for (const group of rules.putTogether || []) {
    if (!Array.isArray(group)) continue;
    const validIndices = group.map((k) => keyToIdx.get(k)).filter((i) => i !== undefined);
    if (validIndices.length < 2) continue;
    const root = find(validIndices[0]);
    for (let i = 1; i < validIndices.length; i += 1) {
      const other = find(validIndices[i]);
      if (other !== root) {
        // Respect newer keepApart pairs if they somehow coexist.
        parent[other] = root;
      }
    }
    manualGroups.add(root);
  }

  const clusterMap = new Map();
  for (let i = 0; i < tickets.length; i += 1) {
    const r = find(i);
    if (!clusterMap.has(r)) clusterMap.set(r, { members: [], manual: false });
    clusterMap.get(r).members.push(i);
    if (manualGroups.has(r)) clusterMap.get(r).manual = true;
  }

  const clusters = [...clusterMap.values()];

  const avgClusterSim = (a, b) => {
    let total = 0;
    let count = 0;
    for (const i of a.members) {
      for (const j of b.members) {
        const s = sim[i][j];
        if (s < 0) return -1; // keepApart blocks merge
        total += s;
        count += 1;
      }
    }
    return count > 0 ? total / count : 0;
  };

  while (clusters.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestScore = threshold;

    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        const score = avgClusterSim(clusters[i], clusters[j]);
        if (score >= bestScore && score > -1) {
          if (score > bestScore || bestI === -1) {
            bestScore = score;
            bestI = i;
            bestJ = j;
          }
        }
      }
    }

    if (bestI === -1) break;
    clusters[bestI] = {
      members: clusters[bestI].members.concat(clusters[bestJ].members),
      manual: clusters[bestI].manual || clusters[bestJ].manual,
    };
    clusters.splice(bestJ, 1);
  }

  // One outage gets described many ways ("error 809", "timed out"), which splits it into small
  // piles. Two piles that name the same thing on the same day are one pile.
  const summaryWords = tickets.map((t) => new Set(tokenize(t.summary).map((w) => w.stem)));
  const created = tickets.map((t) => parseTimeMs(t.created));
  const thing = (members) => {
    const seen = new Map();
    for (const i of members) {
      for (const w of summaryWords[i]) seen.set(w, (seen.get(w) ?? 0) + 1);
    }
    return [...seen]
      .filter(([w, n]) => n >= 2 && n / members.length >= 0.6 && !EVERYDAY.has(w))
      .sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const sameDay = (a, b) => {
    const at = [...a, ...b].map((i) => created[i]).filter((ms) => ms !== null);
    return at.length > 0 && Math.max(...at) - Math.min(...at) <= ONE_DAY_MS;
  };
  for (let i = 0; i < clusters.length; i += 1) {
    for (let j = clusters.length - 1; j > i; j -= 1) {
      const [a, b] = [clusters[i], clusters[j]];
      if (a.members.length < 2 || b.members.length < 2) continue;
      const word = thing(a.members);
      if (!word || word !== thing(b.members) || !sameDay(a.members, b.members)) continue;
      if (avgClusterSim(a, b) <= 0) continue;
      clusters[i] = { members: a.members.concat(b.members), manual: a.manual || b.manual };
      clusters.splice(j, 1);
    }
  }
  // Loose tickets naming the same thing are only suggested. A person decides.
  const maybeFor = (members) => {
    const word = thing(members);
    if (!word) return [];
    return clusters
      .filter((c) => c.members.length === 1 && summaryWords[c.members[0]].has(word))
      .map((c) => c.members[0])
      .filter((i) => sameDay(members, [i]) && members.every((m) => sim[i][m] >= 0))
      .map((i) => tickets[i].key);
  };

  const piles = [];
  for (const cluster of clusters) {
    const members = cluster.members;
    const required = cluster.manual ? 2 : minSize;
    if (members.length < required) continue;

    // Average pairwise similarity inside the pile (clamping keepApart -1 to 0 for display).
    let pairSum = 0;
    let pairCount = 0;
    let centerIdx = members[0];
    let bestCenterAvg = -Infinity;

    for (const i of members) {
      let rowSum = 0;
      let rowCount = 0;
      for (const j of members) {
        if (i === j) continue;
        const val = Math.max(0, sim[i][j]);
        rowSum += val;
        rowCount += 1;
        if (i < j) {
          pairSum += val;
          pairCount += 1;
        }
      }
      const avg = rowCount > 0 ? rowSum / rowCount : 0;
      if (avg > bestCenterAvg) {
        bestCenterAvg = avg;
        centerIdx = i;
      }
    }

    const sortedTickets = members
      .map((idx) => tickets[idx])
      .sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
    const keys = sortedTickets.map((t) => t.key);
    const firstAt = sortedTickets[0].created || null;
    const lastAt = sortedTickets[sortedTickets.length - 1].created || null;
    const score = pairCount > 0 ? Math.round((pairSum / pairCount) * 100) / 100 : 1;

    piles.push({
      id: buildPileId(keys),
      title: tickets[centerIdx].summary || keys[0],
      words: findSharedWords(members, vectors, bestDisplay, 4),
      keys,
      maybe: maybeFor(members),
      firstAt,
      lastAt,
      score,
      sentTo: [],
      fresh: [],
    });
  }

  piles.sort((a, b) => {
    if (b.keys.length !== a.keys.length) return b.keys.length - a.keys.length;
    return String(b.lastAt || '').localeCompare(String(a.lastAt || ''));
  });

  return piles;
}

function enrichPilesWithSent(piles, tickets, sentRecords = []) {
  const createdByKey = new Map();
  for (const t of tickets) {
    createdByKey.set(t.key, parseTimeMs(t.created));
  }
  const activeSent = sentRecords.filter((s) => !s.undone);

  return piles.map((pile) => {
    const keySet = new Set(pile.keys);
    const sentToSet = new Set();
    let lastSentMs = null;

    for (const record of activeSent) {
      // Anyone who got the words counts as answered, even when their ticket wouldn't close.
      const told = record.told || record.done || [];
      if (!told.some((k) => keySet.has(k))) continue;
      for (const k of told) {
        if (keySet.has(k)) sentToSet.add(k);
      }
      const atMs = parseTimeMs(record.at);
      if (atMs !== null && (lastSentMs === null || atMs > lastSentMs)) {
        lastSentMs = atMs;
      }
    }

    const sentTo = pile.keys.filter((k) => sentToSet.has(k));
    const fresh =
      lastSentMs === null
        ? []
        : pile.keys.filter((k) => {
            if (sentToSet.has(k)) return false;
            const tMs = createdByKey.get(k);
            return tMs !== null && tMs > lastSentMs;
          });

    return {
      ...pile,
      sentTo,
      fresh,
    };
  });
}

function applyKeepApart(rules, keys) {
  const next = {
    keepApart: (rules?.keepApart || []).map((p) => [...p]),
    putTogether: (rules?.putTogether || []).map((g) => [...g]),
  };
  const keySet = new Set(keys);
  // Remove any keepApart conflicts from existing putTogether groups.
  next.putTogether = next.putTogether
    .map((group) => {
      const kept = group.filter((k) => !keySet.has(k));
      const inBoth = group.filter((k) => keySet.has(k));
      if (inBoth.length >= 2) return kept;
      return group;
    })
    .filter((group) => group.length >= 2);

  const existingPairs = new Set(next.keepApart.map(([a, b]) => pairKey(a, b)));
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const pk = pairKey(keys[i], keys[j]);
      if (!existingPairs.has(pk)) {
        existingPairs.add(pk);
        next.keepApart.push([keys[i], keys[j]].sort());
      }
    }
  }
  return next;
}

function applyPutTogether(rules, keys) {
  const keySet = new Set(keys);
  const next = {
    // Newest putTogether overrides old keepApart between those keys.
    keepApart: (rules?.keepApart || []).filter(([a, b]) => !(keySet.has(a) && keySet.has(b))),
    putTogether: (rules?.putTogether || []).map((g) => [...g]),
  };

  // Merge any existing putTogether groups that overlap with the new keys.
  const merged = new Set(keys);
  const untouched = [];
  for (const group of next.putTogether) {
    if (group.some((k) => merged.has(k))) {
      for (const k of group) merged.add(k);
    } else {
      untouched.push(group);
    }
  }
  untouched.push([...merged].sort());
  next.putTogether = untouched;
  return next;
}

module.exports = {
  DEFAULT_THRESHOLD,
  MIN_PILE_SIZE,
  SEVEN_DAYS_MS,
  SIX_HOURS_MS,
  applyKeepApart,
  applyPutTogether,
  enrichPilesWithSent,
  isErrorCode,
  pileTickets,
  simpleStem,
  tokenize,
};
