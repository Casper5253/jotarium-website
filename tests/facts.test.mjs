import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const facts = JSON.parse(readFileSync(join(ROOT, 'facts.json'), 'utf8'));
const REQUIRED_FACTS = [
  'free',
  'runs-locally',
  'closed-source',
  'no-account',
  'no-telemetry',
  'platforms',
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&([^;\s]+);/g, (entity, body) => {
    const lower = body.toLowerCase();
    if (named[lower]) return named[lower];
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return entity;
  });
}

function visibleCopy(html) {
  const textFragments = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/\b(?:name|property)\s*=\s*["'](?:description|og:description)["']/i.test(tag)) continue;
    const content = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = content?.[1] ?? content?.[2];
    if (value) textFragments.push(decodeEntities(value));
  }
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const alt = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = alt?.[1] ?? alt?.[2];
    if (value) textFragments.push(decodeEntities(value));
  }

  let text = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    .replace(/\s+/g, ' ');
  const blockTag = '(?:p|div|section|article|li|h[1-6]|figcaption|summary|dt|dd|td|th|tr|ol|ul|nav|footer|header|main|figure|details|blockquote|br)';
  text = text
    .replace(new RegExp(`</?${blockTag}\\b[^>]*>`, 'gi'), '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(`${textFragments.join('\n')}\n${text}`);
}

function statements(copy) {
  const found = [];
  for (const line of copy.split(/\r?\n/)) {
    const cleanLine = line.replace(/\s+/g, ' ').trim();
    if (!cleanLine) continue;
    for (const part of cleanLine.split(/(?<=[.!?])\s+/)) {
      const statement = part.trim();
      if (statement && !statement.endsWith('?')) found.push(statement);
    }
  }
  return found;
}

function canonical(text) {
  return decodeEntities(String(text))
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function phraseIndex(text, phrase) {
  const source = ` ${canonical(text)} `;
  const needle = ` ${canonical(phrase)} `;
  return source.indexOf(needle);
}

function hasNegationBefore(text, index) {
  const prefix = text.slice(Math.max(0, index - 24), index);
  return /\b(?:not|never|isn t|isnt|doesn t|doesnt|no longer)\b/.test(prefix);
}

function supportsFact(statement, id) {
  if (typeof facts[id] !== 'string') return false;
  const source = ` ${canonical(statement)} `;
  const index = phraseIndex(statement, facts[id]);
  return index !== -1 && !hasNegationBefore(source, index);
}

function supportsAnyFact(statement, ids) {
  return ids.some((id) => supportsFact(statement, id));
}

const SIMPLE_RULES = [
  {
    topic: 'cost',
    trigger: /\bfree to download\b|\bjotarium is free\b|\bjotarium costs?\b|\bcosts? \d|\bcosts? money\b|\bcosts? anything\b|\bprice of jotarium\b|\bjotarium subscription\b|\bpaid version\b|\bfree trial\b|\bfreemium\b|\bin app purchases?\b/,
    facts: ['free'],
  },
  {
    topic: 'account',
    trigger: /\baccounts?\b|\bsign up\b|\bregistration\b/,
    facts: ['no-account'],
  },
  {
    topic: 'source licensing',
    trigger: /\bopen source\b|\bclosed source\b|\bsource code\b/,
    facts: ['closed-source'],
  },
  {
    topic: 'telemetry',
    trigger: /\btelemetry\b|\banalytics\b|\bdiagnostics\b/,
    facts: ['no-telemetry'],
  },
  {
    topic: 'tracking',
    trigger: /\btrackers?\b|\btracking\b/,
    facts: ['no-trackers'],
  },
  {
    topic: 'ads',
    trigger: /\bads\b/,
    facts: ['no-ads'],
  },
  {
    topic: 'local operation',
    trigger: /\bruns(?: entirely)? on your(?: own)? computer\b|\bdoes not run locally\b|\bdoesn t run locally\b|\bnot run locally\b/,
    facts: ['runs-locally'],
  },
  {
    topic: 'local save',
    trigger: /\bsave lives locally\b|\bsingle sqlite save\b/,
    facts: ['local-save', 'save-format'],
  },
  {
    topic: 'update check',
    trigger: /\bfetches\b|\bnew version is out\b|\bsmall file once a day\b/,
    facts: ['update-check'],
  },
];

const MOVEMENT_VERB = /\b(?:sends?|sending|sent|shares?|shar(?:ed|ing)|sells?|selling|sold|forward(?:s|ed|ing)?)\b/;
const MOVEMENT_CONTEXT = /\b(?:jotarium|data|saves?|work|tasks?|projects?|items?|notes?|records?|files?|cloud|servers?|remote|third part(?:y|ies)|off (?:your|the) (?:computer|machine|device))\b/;
const MOVEMENT_CLAIM = /\b(?:upload|mirror)(?:s|ed|ing)?\b|\bsync(?:s|ed|ing|hroni[sz](?:e[sd]?|ing|ation))?\b|\btransfer(?:s|red|ring)?\b|\btransmit(?:s|ted|ting)?\b|\bdata anywhere\b/;
const REMOTE_STORAGE = /\b(?:saves?|data|work)\b.*\bcloud\b|\bcloud\b.*\b(?:saves?|data|work)\b|\bruns? (?:in|on) the cloud\b|\bstor(?:e[sd]?|ing)\b.*\b(?:cloud|servers?|remote)\b/;
const DATA_COLLECTION = /\bcollect(?:s|ed|ing)?\b.*\b(?:data|saves?)\b|\b(?:data|saves?)\b.*\bcollected\b/;
const APPROVED_MOVEMENT_STATEMENTS = new Set([
  ...Object.values(facts),
  `Jotarium has ${facts['no-cloud-sync']}`,
  `Sync: Jotarium has ${facts['no-cloud-sync']}`,
  `There is ${facts['no-account']}, ${facts['no-cloud-sync']} and ${facts['no-telemetry']}`,
].map(canonical));

const PLATFORM_CLAIM = /\bavailable (?:for|on)\b|\bruns? on\b|\bsupports?\b|\bdownload (?:the|for)\b|\bbuild (?:needs|for)\b|\bplatforms?\b/;
const PLATFORM_TOKENS = ['linux', 'windows', 'macos', 'mac', 'android', 'ios', 'iphone', 'ipad', 'chromeos', 'chrome os'];
const PLATFORM_DETAIL_TOKENS = ['x64', 'arm64', 'x86', 'intel', 'apple silicon', 'powerpc', '32 bit', '64 bit'];
const WINDOWS_VERSION = /\bwindows (?:xp|vista|7|8|10|11)\b/;

function tokenPattern(token) {
  return new RegExp(`\\b${token.replace(/ /g, '\\s+')}\\b`);
}

function platformViolations(statement) {
  const source = canonical(statement);
  if (!PLATFORM_CLAIM.test(source)) return [];
  const platformFact = canonical(facts.platforms ?? '');
  const violations = [];
  for (const token of PLATFORM_TOKENS) {
    const pattern = tokenPattern(token);
    const match = pattern.exec(source);
    if (!match) continue;
    if (!pattern.test(platformFact)) {
      violations.push(`platforms: ${token} is not in facts.json`);
    } else if (hasNegationBefore(source, match.index)) {
      violations.push(`platforms: ${token} is negated`);
    }
  }
  for (const token of PLATFORM_DETAIL_TOKENS) {
    const pattern = tokenPattern(token);
    if (pattern.test(source) && !pattern.test(platformFact)) {
      violations.push(`platforms: ${token} is not in facts.json`);
    }
  }
  const windowsVersion = WINDOWS_VERSION.exec(source)?.[0];
  if (windowsVersion && !platformFact.includes(windowsVersion)) {
    violations.push(`platforms: ${windowsVersion} is not in facts.json`);
  }
  const platformList = canonical((facts.platforms ?? '').split(';')[0]);
  if (/\bonly\b/.test(source) && platformList && phraseIndex(statement, platformList) === -1) {
    violations.push('platforms: an only-platform claim does not match facts.json');
  }

  const requirement = (facts.platforms ?? '')
    .split(';')
    .map((part) => canonical(part))
    .find((part) => part.startsWith('the mac build needs'));
  if (/\bmacos \d+\b/.test(source) && requirement && phraseIndex(statement, requirement) === -1) {
    violations.push('platforms: macOS version requirement does not match facts.json');
  }
  return violations;
}

function lintStatement(statement) {
  const source = canonical(statement);
  const violations = [];
  const describesMovement = MOVEMENT_CLAIM.test(source)
    || REMOTE_STORAGE.test(source)
    || DATA_COLLECTION.test(source)
    || (MOVEMENT_VERB.test(source) && MOVEMENT_CONTEXT.test(source));
  if (describesMovement && !APPROVED_MOVEMENT_STATEMENTS.has(source)) {
    violations.push('data movement: statement is not supported by facts.json');
  }
  for (const rule of SIMPLE_RULES) {
    if (rule.trigger.test(source) && !supportsAnyFact(statement, rule.facts)) {
      violations.push(`${rule.topic}: statement is not supported by facts.json`);
    }
  }
  violations.push(...platformViolations(statement));
  return violations;
}

function inlineText(fragment) {
  return visibleCopy(fragment).replace(/\s+/g, ' ').trim();
}

function visibleFaq(html) {
  const section = html.match(/<section\b[^>]*\bid=["']faq["'][^>]*>([\s\S]*?)<\/section>/i)?.[1] ?? '';
  const items = [];
  const itemPattern = /<article\b[^>]*\bfaq-item\b[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>([\s\S]*?)<\/article>/gi;
  for (const match of section.matchAll(itemPattern)) {
    items.push({ question: inlineText(match[1]), answer: inlineText(match[2]) });
  }
  return items;
}

function faqSchema(html) {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const document = JSON.parse(match[1]);
    if (document['@type'] === 'FAQPage') return document;
  }
  return null;
}

test('facts.json contains the required approved facts as plain values', () => {
  for (const id of REQUIRED_FACTS) {
    assert.equal(typeof facts[id], 'string', `${id} is missing`);
    assert.notEqual(facts[id].trim(), '', `${id} is blank`);
  }
  for (const [id, value] of Object.entries(facts)) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${id} is not a short kebab-case id`);
    assert.equal(typeof value, 'string', `${id} does not have a plain string value`);
  }
  assert.match(canonical(facts.platforms), /\bwindows\b/);
  assert.match(canonical(facts.platforms), /\bmacos\b/);
});

test('pages state only fact-like claims approved in facts.json', () => {
  const htmlFiles = walk(ROOT).filter((path) => path.endsWith('.html'));
  const surfaces = htmlFiles.map((path) => ({
    name: relative(ROOT, path).replaceAll('\\', '/'),
    copy: visibleCopy(readFileSync(path, 'utf8')),
  }));
  surfaces.push({ name: 'llms.txt', copy: readFileSync(join(ROOT, 'llms.txt'), 'utf8') });

  const violations = [];
  for (const surface of surfaces) {
    for (const statement of statements(surface.copy)) {
      for (const violation of lintStatement(statement)) {
        violations.push(`${surface.name}: ${violation}: ${statement}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('the fact lint rejects unsupported fact-like claims', () => {
  const wrongClaims = [
    'Jotarium is open-source software.',
    'Jotarium requires an account.',
    'Jotarium collects telemetry.',
    'Jotarium sends diagnostics.',
    'Jotarium is available for Linux.',
    'Jotarium is available for Windows ARM64.',
    'Jotarium is available for macOS 12.',
    'Jotarium is only available for Windows x64.',
    'Jotarium is not free to download and play.',
    'Jotarium stores your save in the cloud.',
    'Jotarium sells your data.',
    'Your data is sent to Jotarium servers.',
    'Jotarium has no telemetry but uploads your save to a remote server.',
    'Jotarium mirrors your projects to its servers every night.',
    'Jotarium has no cloud sync but syncs your projects each night.',
    'Jotarium runs on your own computer and sends your task titles off the device.',
    'Jotarium is a free trial.',
    'You need to sign up for Jotarium.',
    'Jotarium does not run locally.',
  ];
  for (const claim of wrongClaims) {
    assert.notDeepEqual(lintStatement(claim), [], claim);
  }
});

test('FAQPage JSON-LD answers match the visible FAQ text', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const visible = visibleFaq(html);
  assert.ok(visible.length >= 5 && visible.length <= 7, `expected 5 to 7 visible FAQ entries, read ${visible.length}`);

  const schema = faqSchema(html);
  assert.ok(schema, 'FAQPage JSON-LD is missing');
  assert.equal(schema['@context'], 'https://schema.org');
  assert.ok(Array.isArray(schema.mainEntity), 'FAQPage mainEntity is not an array');
  const structured = schema.mainEntity.map((entity) => {
    assert.equal(entity['@type'], 'Question');
    assert.equal(entity.acceptedAnswer?.['@type'], 'Answer');
    return {
      question: String(entity.name ?? '').replace(/\s+/g, ' ').trim(),
      answer: String(entity.acceptedAnswer?.text ?? '').replace(/\s+/g, ' ').trim(),
    };
  });
  assert.deepEqual(structured, visible);
});

test('discovery files exist and point at the public pages', () => {
  const sitemap = readFileSync(join(ROOT, 'sitemap.xml'), 'utf8');
  const robots = readFileSync(join(ROOT, 'robots.txt'), 'utf8');
  const llms = readFileSync(join(ROOT, 'llms.txt'), 'utf8');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(urls, ['https://jotarium.com/', 'https://jotarium.com/guide/']);
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, /^Sitemap: https:\/\/jotarium\.com\/sitemap\.xml$/m);
  assert.match(llms, /^# Jotarium$/m);
  assert.match(llms, /https:\/\/jotarium\.com\/guide\//);
});
