import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { ident, lexer, parse as parseCss } from 'css-tree';
import { parse } from 'parse5';
import { TRACER_APP_STORE_URL } from '../src/lib/tracerAppStore.js';
import { resolveAppStoreHref } from '../src/lib/appStoreBadge.js';
import {
  getNavigationAriaCurrent,
  hasExactActiveNavigationItem,
} from '../src/lib/navigationActive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_ORIGIN = 'https://invisiblesloth.com';
const SOCIAL_IMAGE_URL = `${SITE_ORIGIN}/social-card.png`;
const SOCIAL_IMAGE_ALT =
  'Invisible Sloth social card featuring the Invisible Sloth name, “Imaginative Games & Apps,” and Sloth-Luc, the ghost sloth logo.';
const DEFAULT_ROBOTS = 'index, follow, max-image-preview:large, noai, noimageai';
const NOT_FOUND_ROBOTS = 'noindex, nofollow, noai, noimageai';
const EXPECTED_ROBOTS_FILE = `${[
  'User-agent: *',
  'Content-signal: search=yes, ai-input=yes, ai-train=no',
  'Allow: /',
  '',
  '# AI model-training and dataset crawlers',
  'User-agent: Amazonbot',
  'Disallow: /',
  '',
  'User-agent: Applebot-Extended',
  'Disallow: /',
  '',
  'User-agent: Bytespider',
  'Disallow: /',
  '',
  'User-agent: CCBot',
  'Disallow: /',
  '',
  'User-agent: ClaudeBot',
  'Disallow: /',
  '',
  'User-agent: Google-Extended',
  'Disallow: /',
  '',
  'User-agent: GPTBot',
  'Disallow: /',
  '',
  'User-agent: meta-externalagent',
  'Disallow: /',
  '',
  `Sitemap: ${SITE_ORIGIN}/sitemap-index.xml`,
].join('\n')}\n`;

const ROUTES = [
  {
    path: '/',
    output: 'dist/index.html',
    title: 'Invisible Sloth | Tracer, Games & Developer Tools',
    description:
      'Invisible Sloth creates Tracer, a private iPhone time tracker, the Roxy Playdate game engine, and Drawing Zoo, a collaborative board game.',
    structuredData: 'homepage',
  },
  {
    path: '/tracer/',
    output: 'dist/tracer/index.html',
    title: 'Tracer: Personal Time Tracker for iPhone | Invisible Sloth',
    description:
      'Keep a clear record of your time with Tracer for iPhone. Track projects, hobbies, work, and everyday life. No sign-up or subscription.',
    structuredData: 'tracer',
  },
  {
    path: '/tracer/release-notes/',
    output: 'dist/tracer/release-notes/index.html',
    title: 'Tracer Release Notes | Invisible Sloth',
    description: 'Release history for Tracer, the personal time tracker for iPhone.',
  },
  {
    path: '/privacy/',
    output: 'dist/privacy/index.html',
    title: 'Invisible Sloth Website Privacy Policy',
    description: 'Privacy policy for the Invisible Sloth website.',
  },
  {
    path: '/terms/',
    output: 'dist/terms/index.html',
    title: 'Invisible Sloth Website Terms of Use',
    description: 'Terms of use for the Invisible Sloth website.',
  },
  {
    path: '/tracer/privacy/',
    output: 'dist/tracer/privacy/index.html',
    title: 'Tracer Privacy Policy',
    description:
      'Privacy policy for Tracer, the local-only iOS time tracker from Invisible Sloth, LLC.',
  },
  {
    path: '/tracer/terms/',
    output: 'dist/tracer/terms/index.html',
    title: 'Tracer License Information',
    description:
      'License information for Tracer, the iOS time tracker from Invisible Sloth, LLC.',
  },
];

const EXPECTED_URLS = ROUTES.map((route) => `${SITE_ORIGIN}${route.path}`);
const CANONICAL_PATHS = new Map(
  ROUTES.map((route) => [normalizePath(route.path), route.path]),
);
const PROHIBITED_APPLICATION_KEYS = new Set([
  'offers',
  'aggregateRating',
  'review',
  'downloadUrl',
  'installUrl',
  'softwareVersion',
]);
const failures = [];

function fail(message) {
  failures.push(message);
}

function normalizePath(pathname) {
  return pathname.replace(/\/+$/, '') || '/';
}

function decodeHtml(value) {
  const namedEntities = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    quot: '"',
  };

  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&(amp|apos|gt|lt|quot);/g, (_, name) => namedEntities[name]);
}

function parseAttributes(tag) {
  const attributes = new Map();
  const content = tag.replace(/^<[^\s>]+|\/?\s*>$/g, '');
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

  for (const match of content.matchAll(pattern)) {
    attributes.set(
      match[1].toLowerCase(),
      decodeHtml(match[2] ?? match[3] ?? match[4] ?? ''),
    );
  }

  return attributes;
}

function tagsNamed(html, name) {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
}

function metaContents(html, key, value) {
  return tagsNamed(html, 'meta')
    .map((tag) => parseAttributes(tag))
    .filter((attributes) => attributes.get(key) === value)
    .map((attributes) => attributes.get('content'));
}

function metaContent(html, key, value) {
  return metaContents(html, key, value)[0];
}

function linksWithRel(html, rel) {
  return tagsNamed(html, 'link')
    .map((tag) => parseAttributes(tag))
    .filter((attributes) => (attributes.get('rel') ?? '').split(/\s+/).includes(rel))
    .map((attributes) => ({ href: attributes.get('href'), attributes }));
}

function linkHref(html, rel) {
  return linksWithRel(html, rel)[0];
}

function titleText(html) {
  const match = html.match(/<title>([\s\S]*?)<\/title>/i);
  return match ? decodeHtml(match[1]) : undefined;
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    fail(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}.`);
  }
}

function assertDeepEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    fail(`${label} does not match the expected structure.`);
  }
}

function expectedIdentityNodes() {
  return [
    {
      '@type': 'WebSite',
      '@id': `${SITE_ORIGIN}/#website`,
      url: `${SITE_ORIGIN}/`,
      name: 'Invisible Sloth',
      alternateName: 'invisiblesloth.com',
      publisher: { '@id': `${SITE_ORIGIN}/#organization` },
    },
    {
      '@type': 'Organization',
      '@id': `${SITE_ORIGIN}/#organization`,
      name: 'Invisible Sloth',
      legalName: 'Invisible Sloth, LLC',
      url: `${SITE_ORIGIN}/`,
      sameAs: ['https://github.com/invisiblesloth'],
      logo: { '@id': `${SITE_ORIGIN}/#logo` },
    },
    {
      '@type': 'ImageObject',
      '@id': `${SITE_ORIGIN}/#logo`,
      url: `${SITE_ORIGIN}/apple-touch-icon.png`,
      contentUrl: `${SITE_ORIGIN}/apple-touch-icon.png`,
      width: 180,
      height: 180,
    },
  ];
}

function expectedHomepageGraph() {
  return {
    '@context': 'https://schema.org',
    '@graph': expectedIdentityNodes(),
  };
}

function expectedTracerGraph(route) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...expectedIdentityNodes(),
      {
        '@type': 'WebPage',
        '@id': `${SITE_ORIGIN}/tracer/#webpage`,
        url: `${SITE_ORIGIN}/tracer/`,
        name: route.title,
        description: route.description,
        isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        mainEntity: { '@id': `${SITE_ORIGIN}/tracer/#app` },
      },
      {
        '@type': 'MobileApplication',
        '@id': `${SITE_ORIGIN}/tracer/#app`,
        url: `${SITE_ORIGIN}/tracer/`,
        name: 'Tracer',
        description: route.description,
        operatingSystem: 'iOS 18 or later',
        applicationCategory: 'UtilitiesApplication',
        publisher: { '@id': `${SITE_ORIGIN}/#organization` },
      },
    ],
  };
}

function jsonLdScripts(html, relativePath) {
  const scripts = Array.from(
    html.matchAll(/<script\b[^>]*\btype="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi),
    (match) => match[1],
  );
  const parsed = [];

  scripts.forEach((content, index) => {
    try {
      parsed.push(JSON.parse(content));
    } catch (error) {
      fail(`${relativePath} JSON-LD script ${index + 1} is not parseable: ${error.message}`);
    }
  });

  return parsed;
}

function validateLocalReferences(graph, relativePath) {
  if (!Array.isArray(graph?.['@graph'])) {
    fail(`${relativePath} JSON-LD is missing an @graph array.`);
    return;
  }

  const ids = new Set(graph['@graph'].map((node) => node?.['@id']).filter(Boolean));
  const referenceProperties = ['publisher', 'logo', 'isPartOf', 'mainEntity'];

  for (const node of graph['@graph']) {
    for (const property of referenceProperties) {
      const reference = node?.[property];

      if (reference && typeof reference === 'object' && '@id' in reference && !ids.has(reference['@id'])) {
        fail(`${relativePath} JSON-LD ${property} reference does not resolve within the graph.`);
      }
    }
  }
}

function findProhibitedKeys(value, location = '$') {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findProhibitedKeys(item, `${location}[${index}]`));
  }

  if (!value || typeof value !== 'object') {
    return [];
  }

  const found = [];

  for (const [key, child] of Object.entries(value)) {
    if (PROHIBITED_APPLICATION_KEYS.has(key)) {
      found.push(`${location}.${key}`);
    }

    found.push(...findProhibitedKeys(child, `${location}.${key}`));
  }

  return found;
}

function validateStructuredData(route, html) {
  const scripts = jsonLdScripts(html, route.output);

  if (!route.structuredData) {
    if (scripts.length > 0) {
      fail(`${route.output} should not emit page-specific JSON-LD.`);
    }
    return;
  }

  if (scripts.length !== 1) {
    fail(`${route.output} must emit exactly one JSON-LD script.`);
    return;
  }

  const graph = scripts[0];
  const expected =
    route.structuredData === 'homepage' ? expectedHomepageGraph() : expectedTracerGraph(route);
  assertDeepEqual(graph, expected, `${route.output} JSON-LD`);
  validateLocalReferences(graph, route.output);

  if (route.structuredData === 'tracer') {
    for (const propertyPath of findProhibitedKeys(graph)) {
      fail(`${route.output} JSON-LD contains prohibited prelaunch property ${propertyPath}.`);
    }
  }
}

function validateInternalLinks(route, html) {
  for (const tag of tagsNamed(html, 'a')) {
    const href = parseAttributes(tag).get('href');

    if (!href || href.startsWith('#')) {
      continue;
    }

    let url;

    try {
      url = new URL(href, `${SITE_ORIGIN}${route.path}`);
    } catch {
      fail(`${route.output} contains an invalid anchor URL: ${href}.`);
      continue;
    }

    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== SITE_ORIGIN) {
      continue;
    }

    const canonicalPath = CANONICAL_PATHS.get(normalizePath(url.pathname));

    if (canonicalPath && url.pathname !== canonicalPath) {
      fail(
        `${route.output} links to ${href}; use canonical path ${canonicalPath} while preserving any query or hash.`,
      );
    }
  }
}

function* elements(node) {
  if (node.tagName) {
    yield node;
  }

  for (const child of node.childNodes ?? []) {
    yield* elements(child);
  }
}

function elementAttribute(element, name) {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

// Resolve literal inline hiding declarations without simulating the stylesheet cascade.
function isHiddenByInlineStyle(style) {
  if (!style) {
    return false;
  }

  const declarations = new Map();
  for (const declaration of parseCss(style, { context: 'declarationList' }).children) {
    if (declaration.type !== 'Declaration') {
      continue;
    }
    const property = ident.decode(declaration.property).toLowerCase();
    if (property !== 'display' && property !== 'visibility') {
      continue;
    }
    const priority = declaration.important;
    const important = priority === true ||
      (typeof priority === 'string' && ident.decode(priority).toLowerCase() === 'important');
    if ((priority && !important) || (declarations.get(property)?.important && !important)) {
      continue;
    }

    const tokens = declaration.value.children;
    const token = tokens?.size === 1 ? tokens.first : undefined;
    const keyword = token?.type === 'Identifier' ? ident.decode(token.name).toLowerCase() : undefined;
    const hides = property === 'display' ? keyword === 'none' : keyword === 'hidden';
    if (hides || lexer.matchProperty(property, declaration.value).matched) {
      declarations.set(property, { important, hides });
    }
  }
  return [...declarations.values()].some(({ hides }) => hides);
}

function isHidden(node) {
  if (!node.tagName) {
    return false;
  }
  const classes = (elementAttribute(node, 'class') ?? '').split(/[\t\n\f\r ]+/);
  return elementAttribute(node, 'hidden') !== undefined ||
    classes.includes('hidden') ||
    classes.includes('invisible') ||
    isHiddenByInlineStyle(elementAttribute(node, 'style'));
}

function isHiddenInPage(node) {
  for (let current = node; current; current = current.parentNode) {
    if (isHidden(current)) {
      return true;
    }
  }
  return false;
}

function textContent(node) {
  if (node.nodeName === '#text') {
    return node.value;
  }
  if (['script', 'style', 'template'].includes(node.tagName) || isHidden(node)) {
    return '';
  }
  return (node.childNodes ?? []).map(textContent).join('');
}

function renderedText(node) {
  return textContent(node).replace(/\s+/g, ' ').trim();
}

function hasSectionHeading(section, tagName, title) {
  return section.childNodes.some((child) => child.tagName === tagName && renderedText(child) === title);
}

function nearestSection(node) {
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (parent.tagName === 'section') {
      return parent;
    }
  }
}

function hasClass(element, className) {
  return (elementAttribute(element, 'class') ?? '').split(/\s+/).includes(className);
}

function validateTracerSupportAnchors(route, pageElements) {
  const supportHeading = pageElements.find((element) => element.tagName === 'h2' &&
    renderedText(element) === 'Support' && !isHiddenInPage(element));
  const supportSection = supportHeading && nearestSection(supportHeading);
  for (const id of ['support', 'data-and-backups']) {
    const targets = pageElements.filter((element) => elementAttribute(element, 'id') === id);
    if (targets.length !== 1 || targets[0].tagName !== 'section') {
      const tags = targets.map((element) => element.tagName).join(', ') || 'none';
      fail(`${route.output} must have one unique section with id="${id}"; found ${tags}.`);
    } else if (isHiddenInPage(targets[0])) {
      fail(`${route.output} section with id="${id}" must be visible.`);
    } else if (id === 'support' && targets[0] !== supportSection) {
      fail(`${route.output} id="support" must belong to the nearest section containing the visible Support heading.`);
    } else if (id === 'data-and-backups' && !hasSectionHeading(targets[0], 'h3', 'Data and Backups')) {
      fail(`${route.output} id="${id}" must belong to the Data and Backups section.`);
    }
  }
}

function validateTracerBackupLink(route, pageElements) {
  const freeSection = pageElements.find(
    (element) => element.tagName === 'section' && !isHiddenInPage(element) &&
      hasSectionHeading(element, 'h2', 'Use Tracer Free'),
  );
  const backupLinks = (freeSection ? [...elements(freeSection)] : [])
    .filter(
      (element) => element.tagName === 'a' && !isHiddenInPage(element) &&
        renderedText(element) === 'Data and Backups',
    )
    .map((element) => elementAttribute(element, 'href'));
  assertDeepEqual(
    backupLinks,
    ['#data-and-backups'],
    `${route.output} visible Data and Backups link in Use Tracer Free`,
  );
}

function validateTracerStatus(route, pageElements) {
  const homepage = route.path === '/';
  const scope = homepage
    ? pageElements.filter((element) => hasClass(element, 'project-card')).find((card) =>
        [...elements(card)].some((element) =>
          hasClass(element, 'project-card__title') && renderedText(element) === 'Tracer',
        ),
      )
    : pageElements.find((element) => element.tagName === 'main' && hasClass(element, 'tracer-page'));

  if (!scope) {
    fail(`${route.output} is missing the rendered Tracer content.`);
    return;
  }

  const content = [...elements(scope)];
  const copy = renderedText(scope);
  if (/currently in private beta|In External Testing/i.test(copy)) {
    fail(`${route.output} contains obsolete Tracer testing status.`);
  }

  if (homepage) {
    const badges = content.filter((element) => hasClass(element, 'badge__label') &&
      !isHiddenInPage(element)).map(renderedText);
    assertDeepEqual(badges, ['Apple Platforms'], `${route.output} visible Tracer platform badge`);
    const learnMoreLinks = content.filter((element) => element.tagName === 'a' &&
      renderedText(element) === 'Learn More About Tracer' && !isHiddenInPage(element));
    assertDeepEqual(learnMoreLinks.map((element) => elementAttribute(element, 'href')),
      ['/tracer/'], `${route.output} visible Learn More About Tracer link`);
    return;
  }

  const download = content.find((element) => hasClass(element, 'tracer-page__download'));
  if (!download || ![...elements(download)].some((element) => element.tagName === 'p' &&
    renderedText(element) === 'For iPhone' && !isHiddenInPage(element))) {
    fail(`${route.output} is missing the visible For iPhone download label.`);
  }

  const expectedDestination = resolveAppStoreHref(TRACER_APP_STORE_URL);
  if (expectedDestination.invalid) {
    fail('TRACER_APP_STORE_URL must be omitted or a valid App Store product URL.');
  }
  const badgeImages = content.filter((element) => element.tagName === 'img' &&
    elementAttribute(element, 'src') === '/assets/download-on-the-app-store.svg');
  if (badgeImages.length !== 1 || isHiddenInPage(badgeImages[0])) {
    fail(`${route.output} must contain exactly one visible App Store badge image.`);
    return;
  }
  const image = badgeImages[0];
  assertEqual(elementAttribute(image, 'alt'), 'Download on the App Store',
    `${route.output} App Store badge alt text`);
  const ancestors = [];
  for (let node = image; node && node !== scope; node = node.parentNode) ancestors.push(node);
  // Accessibility can be suppressed by main/body/html as well as the badge's
  // immediate wrapper. Interaction checks below remain local to the badge.
  for (let node = image; node; node = node.parentNode) {
    if (node.tagName && (elementAttribute(node, 'aria-hidden') === 'true' ||
      elementAttribute(node, 'inert') !== undefined)) {
      fail(`${route.output} App Store badge must be accessible.`);
      break;
    }
  }
  const links = ancestors.filter((node) => node.tagName === 'a');
  if (expectedDestination.href === undefined) {
    if (ancestors.some((node) => ['a', 'button', 'input', 'select', 'textarea', 'summary'].includes(node.tagName) ||
      elementAttribute(node, 'role') !== undefined || elementAttribute(node, 'tabindex') !== undefined ||
      elementAttribute(node, 'contenteditable') !== undefined)) {
      fail(`${route.output} pending App Store badge must be noninteractive with no enclosing link, role, or tab stop.`);
    }
  } else {
    if (links.length !== 1 || image.parentNode !== links[0]) {
      fail(`${route.output} linked App Store badge must have exactly one enclosing link.`);
      return;
    }
    const link = links[0];
    assertEqual(elementAttribute(link, 'href'), expectedDestination.href,
      `${route.output} App Store badge destination`);
    if (!['', '_self', undefined].includes(elementAttribute(link, 'target'))) {
      fail(`${route.output} App Store badge must open in the same tab.`);
    }
    if (elementAttribute(link, 'aria-label') !== undefined ||
      elementAttribute(link, 'aria-labelledby') !== undefined ||
      elementAttribute(image, 'aria-label') !== undefined ||
      elementAttribute(image, 'aria-labelledby') !== undefined ||
      elementAttribute(image, 'role') !== undefined ||
      elementAttribute(link, 'role') !== undefined ||
      elementAttribute(link, 'tabindex') !== undefined ||
      elementAttribute(link, 'download') !== undefined ||
      renderedText(link) !== '') {
      fail(`${route.output} App Store link must retain its native link behavior and image accessible name.`);
    }
  }
}

function decodeAstroSerializedValue(value) {
  if (Array.isArray(value)) {
    if (value[0] === 0) {
      return decodeAstroSerializedValue(value[1]);
    }

    if (value[0] === 1 && Array.isArray(value[1])) {
      return value[1].map((item) => decodeAstroSerializedValue(item));
    }

    return value.map((item) => decodeAstroSerializedValue(item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, decodeAstroSerializedValue(child)]),
    );
  }

  return value;
}

function validateActiveTracerNavigation(route, html) {
  if (!route.path.startsWith('/tracer/')) {
    return;
  }

  const navigationIsland = tagsNamed(html, 'astro-island')
    .map((tag) => parseAttributes(tag))
    .find((attributes) => attributes.get('component-url')?.includes('/SiteNavigation.'));

  if (!navigationIsland) {
    fail(`${route.output} is missing the SiteNavigation island.`);
    return;
  }

  try {
    const serializedProps = JSON.parse(navigationIsland.get('props') ?? '{}');
    const props = decodeAstroSerializedValue(serializedProps);
    const navigationItems = props.sections?.flatMap((section) => section.items ?? []) ?? [];
    const exactActiveMatchExists = hasExactActiveNavigationItem(
      props.activeHref,
      props.sections ?? [],
    );
    const activeItems = navigationItems.filter(
      (item) =>
        getNavigationAriaCurrent(
          props.activeHref,
          item.href,
          exactActiveMatchExists,
        ) === 'page',
    );

    if (activeItems.length !== 1 || activeItems[0].href !== '/tracer/') {
      fail(`${route.output} does not hydrate only /tracer/ with aria-current="page".`);
    }
  } catch (error) {
    fail(`${route.output} has unreadable SiteNavigation props: ${error.message}`);
  }
}

function validatePage(route, html) {
  const canonical = `${SITE_ORIGIN}${route.path}`;
  const sitemapLink = linkHref(html, 'sitemap');
  const requiredMetaTags = [
    ['name', 'description'],
    ['name', 'robots'],
    ['property', 'og:title'],
    ['property', 'og:description'],
    ['property', 'og:type'],
    ['property', 'og:url'],
    ['property', 'og:site_name'],
    ['property', 'og:locale'],
    ['property', 'og:image'],
    ['property', 'og:image:alt'],
    ['property', 'og:image:width'],
    ['property', 'og:image:height'],
    ['name', 'twitter:card'],
    ['name', 'twitter:title'],
    ['name', 'twitter:description'],
    ['name', 'twitter:image'],
    ['name', 'twitter:image:alt'],
  ];

  for (const [key, value] of requiredMetaTags) {
    const count = metaContents(html, key, value).length;

    if (count !== 1) {
      fail(`${route.output} must emit exactly one ${value} meta tag; found ${count}.`);
    }
  }

  const titleCount = Array.from(html.matchAll(/<title>[\s\S]*?<\/title>/gi)).length;
  const canonicalCount = linksWithRel(html, 'canonical').length;
  const sitemapLinkCount = linksWithRel(html, 'sitemap').length;

  if (titleCount !== 1) {
    fail(`${route.output} must emit exactly one title element; found ${titleCount}.`);
  }

  if (canonicalCount !== 1) {
    fail(`${route.output} must emit exactly one canonical link; found ${canonicalCount}.`);
  }

  if (sitemapLinkCount !== 1) {
    fail(`${route.output} must emit exactly one sitemap link; found ${sitemapLinkCount}.`);
  }

  assertEqual(titleText(html), route.title, `${route.output} title`);
  assertEqual(metaContent(html, 'name', 'description'), route.description, `${route.output} description`);
  assertEqual(metaContent(html, 'property', 'og:title'), route.title, `${route.output} og:title`);
  assertEqual(
    metaContent(html, 'property', 'og:description'),
    route.description,
    `${route.output} og:description`,
  );
  assertEqual(metaContent(html, 'name', 'twitter:title'), route.title, `${route.output} twitter:title`);
  assertEqual(
    metaContent(html, 'name', 'twitter:description'),
    route.description,
    `${route.output} twitter:description`,
  );
  assertEqual(linkHref(html, 'canonical')?.href, canonical, `${route.output} canonical`);
  assertEqual(metaContent(html, 'property', 'og:url'), canonical, `${route.output} og:url`);
  assertEqual(metaContent(html, 'property', 'og:type'), 'website', `${route.output} og:type`);
  assertEqual(
    metaContent(html, 'property', 'og:site_name'),
    'Invisible Sloth',
    `${route.output} og:site_name`,
  );
  assertEqual(metaContent(html, 'property', 'og:locale'), 'en_US', `${route.output} og:locale`);
  assertEqual(metaContent(html, 'property', 'og:image'), SOCIAL_IMAGE_URL, `${route.output} og:image`);
  assertEqual(metaContent(html, 'property', 'og:image:alt'), SOCIAL_IMAGE_ALT, `${route.output} og:image:alt`);
  assertEqual(metaContent(html, 'property', 'og:image:width'), '1200', `${route.output} og:image:width`);
  assertEqual(metaContent(html, 'property', 'og:image:height'), '630', `${route.output} og:image:height`);
  assertEqual(metaContent(html, 'name', 'twitter:card'), 'summary_large_image', `${route.output} twitter:card`);
  assertEqual(metaContent(html, 'name', 'twitter:image'), SOCIAL_IMAGE_URL, `${route.output} twitter:image`);
  assertEqual(metaContent(html, 'name', 'twitter:image:alt'), SOCIAL_IMAGE_ALT, `${route.output} twitter:image:alt`);
  assertEqual(metaContent(html, 'name', 'robots'), DEFAULT_ROBOTS, `${route.output} robots`);
  assertEqual(sitemapLink?.href, '/sitemap-index.xml', `${route.output} sitemap link`);
  assertEqual(sitemapLink?.attributes.get('type'), 'application/xml', `${route.output} sitemap link type`);

  if (metaContent(html, 'name', 'twitter:url') !== undefined) {
    fail(`${route.output} must not emit a twitter:url tag.`);
  }

  validateStructuredData(route, html);
  validateInternalLinks(route, html);
  if (route.path === '/' || route.path === '/tracer/') {
    const pageElements = [...elements(parse(html))];
    if (route.path === '/tracer/') {
      validateTracerSupportAnchors(route, pageElements);
      validateTracerBackupLink(route, pageElements);
    }
    validateTracerStatus(route, pageElements);
  }
  validateActiveTracerNavigation(route, html);
}

async function readRequired(relativePath) {
  const absolutePath = path.join(ROOT, relativePath);

  if (!existsSync(absolutePath)) {
    fail(`${relativePath} is missing. Run npm run build before npm run check:seo.`);
    return undefined;
  }

  return readFile(absolutePath, 'utf8');
}

async function validateSitemaps() {
  const indexXml = await readRequired('dist/sitemap-index.xml');
  const sitemapXml = await readRequired('dist/sitemap-0.xml');

  if (!indexXml || !sitemapXml) {
    return;
  }

  const indexLocations = Array.from(indexXml.matchAll(/<loc>(.*?)<\/loc>/g), (match) => decodeHtml(match[1]));
  assertDeepEqual(
    indexLocations,
    [`${SITE_ORIGIN}/sitemap-0.xml`],
    'dist/sitemap-index.xml membership',
  );

  const sitemapLocations = Array.from(
    sitemapXml.matchAll(/<loc>(.*?)<\/loc>/g),
    (match) => decodeHtml(match[1]),
  );
  assertDeepEqual(
    [...sitemapLocations].sort(),
    [...EXPECTED_URLS].sort(),
    'dist/sitemap-0.xml membership',
  );

  if (sitemapLocations.includes(`${SITE_ORIGIN}/404/`)) {
    fail('dist/sitemap-0.xml must exclude the 404 route.');
  }
}

async function validateRobotsFile() {
  const sourceRobots = await readRequired('public/robots.txt');
  const builtRobots = await readRequired('dist/robots.txt');

  if (sourceRobots !== undefined) {
    assertEqual(sourceRobots, EXPECTED_ROBOTS_FILE, 'public/robots.txt contents');
  }

  if (builtRobots !== undefined) {
    assertEqual(builtRobots, EXPECTED_ROBOTS_FILE, 'dist/robots.txt contents');
  }
}

async function validateNotFoundPage() {
  const html = await readRequired('dist/404.html');

  if (!html) {
    return;
  }

  assertEqual(metaContent(html, 'name', 'robots'), NOT_FOUND_ROBOTS, 'dist/404.html robots');
  validateInternalLinks({ path: '/404/', output: 'dist/404.html' }, html);
}

const titles = new Set(ROUTES.map((route) => route.title));
const descriptions = new Set(ROUTES.map((route) => route.description));

if (titles.size !== ROUTES.length) {
  fail('The six-route manifest must use unique page titles.');
}

if (descriptions.size !== ROUTES.length) {
  fail('The six-route manifest must use unique page descriptions.');
}

for (const route of ROUTES) {
  const html = await readRequired(route.output);

  if (html) {
    validatePage(route, html);
  }
}

const homepageHtml = existsSync(path.join(ROOT, 'dist/index.html'))
  ? await readFile(path.join(ROOT, 'dist/index.html'), 'utf8')
  : '';

if (homepageHtml.includes('data-nosnippet')) {
  fail('dist/index.html must keep all Invisible Sloth projects snippet-eligible.');
}

await validateSitemaps();
await validateRobotsFile();
await validateNotFoundPage();

if (failures.length > 0) {
  console.error('SEO check failed:');

  for (const message of failures) {
    console.error(`- ${message}`);
  }

  process.exitCode = 1;
} else {
  console.log('SEO check passed.');
}
