// Builds the static site from src/ into dist/. No dependencies: `node build.mjs`.
//
//   src/pages/*.html     page bodies, each starting with a JSON block in <!--{ ... }-->
//   src/partials/*.html  shared pieces: {{> header}}, {{> footer}}, {{> cta}} ...
//   src/assets/          copied as-is to dist/assets
//
// Template tags: {{> partial}}  {{value}} (HTML-escaped)  {{{value}}} (raw)
//
// Deployment options (environment variables, all optional; defaults = production):
//   BASE_PATH=/crosscompass-law-site  site is served from a sub-path (GitHub Pages project site)
//   PUBLIC_URL=https://…              where this copy lives (share-preview image and link)
//   SITE_NOINDEX=1                    keep search engines out (previews)
//   SCHEDULER_API=/api                scheduling API: "/api" (same site, default), a full URL
//                                     (API hosted elsewhere), or "demo" (in-browser demo calendar)
//   TARGET=github-pages               write .nojekyll and skip Cloudflare-only files

import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist');

const SITE = {
  url: 'https://www.crosscompasslaw.com',
  name: 'Cross + Compass, PLC',
};

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);
const stripTags = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const decode = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

// Prefix root-relative URLs ("/about", "/assets/…") with a sub-path, e.g. for GitHub Pages.
function withBase(html, base) {
  if (!base) return html;
  return html
    .replace(/(\s(?:href|src|action|poster)=")\/(?!\/)/g, `$1${base}/`)
    .replace(/(\s(?:srcset|imagesrcset)=")([^"]*)"/g, (_, attr, list) => `${attr}${list.replace(/(^|,\s*)\/(?!\/)/g, `$1${base}/`)}"`);
}

function render(tpl, data, partials, depth = 0) {
  if (depth > 6) throw new Error('Partials nested too deeply');
  let out = tpl.replace(/\{\{>\s*([\w-]+)\s*\}\}/g, (_, name) => {
    if (!(name in partials)) throw new Error(`Unknown partial "${name}"`);
    return render(partials[name], data, partials, depth + 1);
  });
  out = out.replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, k) => get(data, k) ?? '');
  out = out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => esc(get(data, k) ?? ''));
  return out;
}

function parsePage(raw, file) {
  const m = raw.match(/^<!--(\{[\s\S]*?\})-->\s*/);
  if (!m) throw new Error(`${file}: missing <!--{...}--> front matter`);
  try {
    return { meta: JSON.parse(m[1]), body: raw.slice(m[0].length) };
  } catch (err) {
    throw new Error(`${file}: bad front matter JSON: ${err.message}`);
  }
}

function extractFaqs(html) {
  const faqs = [];
  const re = /<details class="faq__item"[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g;
  let m;
  while ((m = re.exec(html))) {
    const question = decode(stripTags(m[1]));
    const answer = decode(stripTags(m[2].replace(/<a class="link-arrow faq__link"[\s\S]*?<\/a>/g, '')));
    faqs.push({ question, answer });
  }
  return faqs;
}

function jsonLd(page, canonical, faqs) {
  const firmId = `${SITE.url}/#firm`;
  const personId = `${SITE.url}/about#steven-cross`;
  const graph = [
    {
      '@type': 'LegalService',
      '@id': firmId,
      name: SITE.name,
      url: `${SITE.url}/`,
      logo: `${SITE.url}/assets/img/logo-512.png`,
      image: `${SITE.url}/assets/img/og-image.jpg`,
      description:
        'Estate planning, estate and trust administration, and real estate counsel for families and property owners throughout Northern Michigan.',
      telephone: '+1-231-373-5245',
      email: 'steve@crosscompasslaw.com',
      address: {
        '@type': 'PostalAddress',
        streetAddress: '2206 Mitchell Park Drive, Unit #10',
        addressLocality: 'Petoskey',
        addressRegion: 'MI',
        postalCode: '49770',
        addressCountry: 'US',
      },
      areaServed: [
        { '@type': 'AdministrativeArea', name: 'Northern Michigan' },
        { '@type': 'AdministrativeArea', name: 'Emmet County, Michigan' },
        { '@type': 'AdministrativeArea', name: 'Charlevoix County, Michigan' },
      ],
      founder: { '@id': personId },
      knowsAbout: [
        'Estate planning', 'Wills', 'Trusts', 'Powers of attorney', 'Patient advocate designations',
        'Probate', 'Estate administration', 'Trust administration', 'Real estate law',
        'Cottage and family property planning',
      ],
      potentialAction: { '@type': 'ReserveAction', name: 'Schedule a Consultation', target: `${SITE.url}/contact-us` },
    },
    {
      '@type': 'Person',
      '@id': personId,
      name: 'Steven C. Cross',
      jobTitle: 'Attorney & Counselor at Law',
      url: `${SITE.url}/about`,
      image: `${SITE.url}/assets/img/steven-cross.jpg`,
      worksFor: { '@id': firmId },
      alumniOf: [
        { '@type': 'CollegeOrUniversity', name: 'Thomas M. Cooley Law School' },
        { '@type': 'CollegeOrUniversity', name: 'Northern Michigan University' },
      ],
      memberOf: [
        { '@type': 'Organization', name: 'State Bar of Michigan' },
        { '@type': 'Organization', name: 'Rotary Club of Petoskey' },
      ],
    },
    {
      '@type': 'WebSite',
      '@id': `${SITE.url}/#website`,
      url: `${SITE.url}/`,
      name: SITE.name,
      publisher: { '@id': firmId },
      inLanguage: 'en-US',
    },
  ];
  const webpage = {
    '@type': faqs.length ? ['WebPage', 'FAQPage'] : page.meta.person ? ['WebPage', 'ProfilePage'] : 'WebPage',
    '@id': `${canonical}#webpage`,
    url: canonical,
    name: page.meta.title,
    description: page.meta.description,
    isPartOf: { '@id': `${SITE.url}/#website` },
    about: { '@id': page.meta.person ? personId : firmId },
    inLanguage: 'en-US',
  };
  if (faqs.length) {
    webpage.mainEntity = faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    }));
  }
  if (page.meta.breadcrumb) {
    webpage.breadcrumb = {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE.url}/` },
        { '@type': 'ListItem', position: 2, name: page.meta.breadcrumb, item: canonical },
      ],
    };
  }
  graph.push(webpage);
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
}

const MEETING_ICONS = { office: 'office', phone: 'phone', video: 'video' };

async function schedulingData() {
  const url = pathToFileURL(path.join(ROOT, 'scheduling.config.js')).href + `?t=${Date.now()}`;
  const { default: config } = await import(url);
  return {
    durationMinutes: config.durationMinutes,
    topicOptions: config.topics.map((t) => `<option>${esc(t)}</option>`).join('\n                    '),
    meetingChoices: config.meetingTypes
      .map(
        (m, i) => `<div class="choice">
                      <input type="radio" id="m-${esc(m.id)}" name="meetingType" value="${esc(m.id)}"${i === 0 ? ' checked' : ''}>
                      <label for="m-${esc(m.id)}"><svg class="icon" aria-hidden="true"><use href="#i-${MEETING_ICONS[m.id] || 'calendar'}"/></svg><strong>${esc(m.label)}</strong><small>${esc(m.detail || '')}</small></label>
                    </div>`,
      )
      .join('\n                    '),
  };
}

export async function build({ quiet = false } = {}) {
  const started = Date.now();
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await cp(path.join(SRC, 'assets'), path.join(OUT, 'assets'), { recursive: true });

  const partials = {};
  for (const f of await readdir(path.join(SRC, 'partials'))) {
    if (f.endsWith('.html')) partials[f.replace(/\.html$/, '')] = await readFile(path.join(SRC, 'partials', f), 'utf8');
  }

  const versions = {
    css: hash(await readFile(path.join(SRC, 'assets/css/site.css'))),
    js: hash(await readFile(path.join(SRC, 'assets/js/site.js'))),
    scheduler: hash(await readFile(path.join(SRC, 'assets/js/scheduler.js'))),
  };
  const scheduling = await schedulingData();
  const year = new Date().getFullYear();
  const noindex = process.env.SITE_NOINDEX === '1';
  const base = (process.env.BASE_PATH || '').replace(/\/+$/, '');
  const publicUrl = (process.env.PUBLIC_URL || SITE.url).replace(/\/+$/, '');
  const schedulerApi = process.env.SCHEDULER_API || '/api';
  const githubPages = process.env.TARGET === 'github-pages';

  const pages = [];
  for (const file of (await readdir(path.join(SRC, 'pages'))).filter((f) => f.endsWith('.html')).sort()) {
    const raw = await readFile(path.join(SRC, 'pages', file), 'utf8');
    const page = parsePage(raw, file);
    const canonical = page.meta.path === '/' ? `${SITE.url}/` : `${SITE.url}${page.meta.path}`;
    const data = {
      ...page.meta,
      site: SITE,
      year,
      v: versions,
      canonical,
      publicUrl,
      ogUrl: page.meta.path === '/' ? `${publicUrl}/` : `${publicUrl}${page.meta.path}`,
      schedulerApi,
      scheduling,
      cta: { query: '', ...(page.meta.cta || {}) },
    };
    let body = render(page.body, data, partials);
    const faqs = extractFaqs(body);
    data.jsonld = jsonLd(page, canonical, faqs);
    const robots = page.meta.noindex || noindex ? '<meta name="robots" content="noindex">\n' : '';
    data.preload =
      robots +
      (page.meta.preloadHero
        ? '<link rel="preload" as="image" type="image/webp" imagesrcset="/assets/img/lake-sunset-750.webp 750w, /assets/img/lake-sunset-1000.webp 1000w, /assets/img/lake-sunset-1500.webp 1500w, /assets/img/lake-sunset-2500.webp 2500w" imagesizes="100vw" fetchpriority="high">'
        : '');
    data.scripts = page.meta.scheduler
      ? (schedulerApi === 'demo' ? '<script type="module" src="/assets/demo/server/browser-demo.js"></script>\n' : '') +
        `<script src="/assets/js/scheduler.js?v=${versions.scheduler}" defer></script>`
      : '';

    let html = [
      render(partials.head, data, partials),
      `<body class="page-${file.replace(/\.html$/, '')}">`,
      partials.icons,
      render(partials.header, data, partials),
      body,
      render(partials.footer, data, partials),
      '</body>\n</html>\n',
    ].join('\n');

    if (page.meta.nav) {
      html = html.replace(new RegExp(`data-nav="${page.meta.nav}"`, 'g'), `data-nav="${page.meta.nav}" aria-current="page"`);
    }
    html = withBase(html, base);
    const leftover = html.match(/\{\{[^}]*\}\}/);
    if (leftover) throw new Error(`${file}: unrendered template tag ${leftover[0]}`);

    const outName = file === 'index.html' ? 'index.html' : file;
    await writeFile(path.join(OUT, outName), html);
    pages.push({ file, meta: page.meta, canonical });
  }

  // sitemap.xml + robots.txt
  const today = new Date().toISOString().slice(0, 10);
  const urls = pages
    .filter((p) => !p.meta.noindex)
    .map((p) => `  <url><loc>${p.canonical}</loc><lastmod>${today}</lastmod></url>`)
    .join('\n');
  await writeFile(
    path.join(OUT, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
  );
  await writeFile(
    path.join(OUT, 'robots.txt'),
    noindex ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\n\nSitemap: ${SITE.url}/sitemap.xml\n`,
  );

  // In-browser demo calendar: ship the (secret-free) scheduling engine to the browser.
  if (schedulerApi === 'demo') {
    await cp(path.join(ROOT, 'server'), path.join(OUT, 'assets/demo/server'), { recursive: true });
    await cp(path.join(ROOT, 'scheduling.config.js'), path.join(OUT, 'assets/demo/scheduling.config.js'));
  }

  if (githubPages) {
    await writeFile(path.join(OUT, '.nojekyll'), '');
    if (!quiet) console.log(`Built ${pages.length} pages into dist/ for GitHub Pages (base "${base || '/'}", scheduler: ${schedulerApi}) in ${Date.now() - started} ms`);
    return { pages };
  }

  // Hosting rules (Cloudflare Pages / Netlify format).
  const csp = [
    "default-src 'self'",
    "script-src 'self' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${/^https?:\/\//.test(schedulerApi) ? ` ${new URL(schedulerApi).origin}` : ''}`,
    'frame-src https://challenges.cloudflare.com',
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');
  await writeFile(
    path.join(OUT, '_headers'),
    `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
${noindex ? '  X-Robots-Tag: noindex\n' : ''}
/assets/fonts/*
  Cache-Control: public, max-age=31536000, immutable

/assets/css/*
  Cache-Control: public, max-age=31536000, immutable

/assets/js/*
  Cache-Control: public, max-age=31536000, immutable

/assets/img/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=86400
`,
  );
  await writeFile(
    path.join(OUT, '_redirects'),
    ['/home / 301', '/contact /contact-us 301', '/schedule /contact-us 301', '/resources /client-resources 301', ''].join('\n'),
  );

  if (!quiet) console.log(`Built ${pages.length} pages into dist/ in ${Date.now() - started} ms`);
  return { pages, csp };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  build().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
