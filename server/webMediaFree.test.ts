import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  extractSameOriginLinks,
  htmlToReadableMarkdown,
  isValidPublicWebUrl,
  parseBingRssHits,
  parseWikipediaSearchHits,
} from "./webSearchFree";
import {
  filterSafeFastHordeModels,
  isValidImageBuffer,
  isValidMp4Buffer,
  parseGradioImageSsePayload,
  parseGradioVideoSsePayload,
  selectAnimateDiffParams,
} from "./freeMedia";

test("parseBingRssHits extracts public URLs, decodes XML entities, and skips bing internal links", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>TypeScript 5.8 &amp; Beyond</title><link>https://www.typescriptlang.org/docs/</link><description>Official docs &amp; release notes.</description></item>
    <item><title>Internal</title><link>https://www.bing.com/search?q=foo</link><description>Skip</description></item>
    <item><title><![CDATA[Node.js Releases]]></title><link>https://nodejs.org/en/about/previous-releases</link><description><![CDATA[LTS schedule &amp; versions]]></description></item>
  </channel></rss>`;

  const hits = parseBingRssHits(xml, 5);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, "TypeScript 5.8 & Beyond");
  assert.equal(hits[0].url, "https://www.typescriptlang.org/docs/");
  assert.equal(hits[1].title, "Node.js Releases");
  assert.equal(hits[1].snippet, "LTS schedule & versions");
});

test("parseWikipediaSearchHits builds valid wikipedia article URLs", () => {
  const hits = parseWikipediaSearchHits(
    {
      query: {
        search: [
          { title: "TypeScript", snippet: "<span class=\"searchmatch\">TypeScript</span> is a typed superset." },
        ],
      },
    },
    3
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, "https://en.wikipedia.org/wiki/TypeScript");
  assert.equal(hits[0].snippet, "TypeScript is a typed superset.");
});

test("htmlToReadableMarkdown strips scripts/styles and extracts title + clean lines", () => {
  const html = `<html><head><title>Test &amp; Page</title><style>body{color:red}</style></head><body><script>alert(1)</script><h1>Hello World</h1><p>First paragraph.</p></body></html>`;
  const parsed = htmlToReadableMarkdown(html);
  assert.equal(parsed.title, "Test & Page");
  assert.match(parsed.markdown, /Hello World/);
  assert.match(parsed.markdown, /First paragraph\./);
  assert.ok(!parsed.markdown.includes("alert(1)"));
});

test("extractSameOriginLinks filters assets and external domains", () => {
  const html = `
    <a href="/docs/intro">Intro</a>
    <a href="https://example.com/guide#top">Guide</a>
    <a href="https://example.com/logo.png">Logo</a>
    <a href="https://other.example/out">External</a>
  `;
  const links = extractSameOriginLinks(html, "https://example.com/", 10);
  assert.deepEqual(links, [
    "https://example.com/docs/intro",
    "https://example.com/guide",
  ]);
});

test("isValidPublicWebUrl blocks localhost and non-http protocols", () => {
  assert.equal(isValidPublicWebUrl("https://nodejs.org/en"), true);
  assert.equal(isValidPublicWebUrl("http://127.0.0.1:3000"), false);
  assert.equal(isValidPublicWebUrl("http://localhost/admin"), false);
  assert.equal(isValidPublicWebUrl("javascript:alert(1)"), false);
  assert.equal(decodeHtmlEntities("A &#39;B&#39; &quot;C&quot;"), "A 'B' \"C\"");
});

test("selectAnimateDiffParams chooses ToonYou for anime prompts and camera loras when requested", () => {
  const anime = selectAnimateDiffParams("anime samurai cherry blossom zoom in");
  assert.equal(anime.base, "ToonYou");
  assert.equal(anime.motion, "guoyww/animatediff-motion-lora-zoom-in");
  assert.equal(anime.steps, 4);

  const realistic = selectAnimateDiffParams("ocean waves at golden hour pan right");
  assert.equal(realistic.base, "epiCRealism");
  assert.equal(realistic.motion, "guoyww/animatediff-motion-lora-pan-right");
});

test("binary image and MP4 header validators accept JPEG/PNG/WEBP/MP4 and reject garbage", () => {
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2100)]);
  assert.deepEqual(isValidImageBuffer(fakeJpeg), { valid: true, mimeType: "image/jpeg" });

  const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2100)]);
  assert.deepEqual(isValidImageBuffer(fakePng), { valid: true, mimeType: "image/png" });

  const fakeWebp = Buffer.alloc(2100);
  fakeWebp.write("RIFF", 0, "ascii");
  fakeWebp.write("WEBP", 8, "ascii");
  assert.deepEqual(isValidImageBuffer(fakeWebp), { valid: true, mimeType: "image/webp" });

  // Reject tiny corrupt 952-byte payload
  assert.equal(isValidImageBuffer(fakeWebp.subarray(0, 952)).valid, false);
  assert.equal(isValidImageBuffer(Buffer.from("<html>error</html>")).valid, false);

  const fakeMp4 = Buffer.alloc(5000);
  fakeMp4.write("ftyp", 4, "ascii");
  assert.equal(isValidMp4Buffer(fakeMp4), true);
  assert.equal(isValidMp4Buffer(Buffer.from("not-an-mp4")), false);
});

test("parseGradioVideoSsePayload and parseGradioImageSsePayload extract outputs and handle errors", () => {
  const sse = [
    "event: generating",
    "data: null",
    "",
    "event: complete",
    'data: [{"video":{"path":"/tmp/gradio/abc/clip.mp4","url":"https://space.hf.space/file=/tmp/gradio/abc/clip.mp4"},"subtitles":null}]',
  ].join("\n");
  const parsed = parseGradioVideoSsePayload(sse);
  assert.equal(parsed.path, "/tmp/gradio/abc/clip.mp4");
  assert.equal(parsed.url, "https://space.hf.space/file=/tmp/gradio/abc/clip.mp4");

  const imgSse =
    'event: complete\ndata: [{"url":"https://flux.hf.space/gradio_api/file=/tmp/a.webp","path":"/tmp/a.webp"}, 42]';
  const parsedImg = parseGradioImageSsePayload(imgSse);
  assert.equal(parsedImg.url, "https://flux.hf.space/gradio_api/file=/tmp/a.webp");
  assert.equal(parsedImg.path, "/tmp/a.webp");

  const errParsed = parseGradioVideoSsePayload("event: error\ndata: null");
  assert.match(errParsed.error || "", /quota/i);
});

test("filterSafeFastHordeModels filters out nsfw/inpainting and sorts by fastest eta", () => {
  const picks = filterSafeFastHordeModels([
    { name: "Deliberate Inpainting", count: 5, eta: 8 },
    { name: "Nova Furry Pony", count: 5, eta: 10 },
    { name: "ICBINP - I Can't Believe It's Not Photography", count: 4, eta: 34 },
    { name: "Rev Animated", count: 3, eta: 17 },
    { name: "SingleWorkerModel", count: 1, eta: 5 },
    { name: "SlowModel", count: 4, eta: 150 },
  ]);
  assert.deepEqual(picks, [
    "Rev Animated",
    "ICBINP - I Can't Believe It's Not Photography",
  ]);
});
