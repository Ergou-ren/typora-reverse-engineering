#!/usr/bin/env node
// Deterministic clean-room EPUB 2/3 & security regression fixture generator
// (Issue #154, ADR 0016). Uses only Node.js built-ins (zero dependencies).
// All generated content is original to this repository and dedicated CC0-1.0.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync, deflateSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = resolve(__dirname, '..', 'fixtures', 'epub')

// ---- Minimal deterministic CRC-32 & ZIP writer (STORED for mimetype, DEFLATE for rest) ----

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC_TABLE[i] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Builds a deterministic EPUB-compliant ZIP buffer (`mimetype` stored uncompressed first).
 * @param {Array<{ name: string; data: Buffer | string; store?: boolean }>} entries
 */
function buildEpubZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  // Fixed DOS timestamp (2026-01-01 00:00:00) for byte-reproducible builds.
  const dosTime = 0x0000
  const dosDate = 0x5c21

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const crc = crc32(rawBuf)
    const store = Boolean(entry.store)
    const compBuf = store ? rawBuf : deflateRawSync(rawBuf, { level: 9 })
    const method = store ? 0 : 8

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 flag
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compBuf.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)

    localParts.push(local, compBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0x0800, 8) // UTF-8 flag
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compBuf.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    centralParts.push(central)
    offset += local.length + compBuf.length
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

// ---- Minimal clean-room RGB PNG generator (no external image libraries) ----

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function makeSyntheticPng(width, height, colorFn) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const row = y * stride
    raw[row] = 0 // filter none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colorFn(x, y, width, height)
      const p = row + 1 + x * 3
      raw[p] = r
      raw[p + 1] = g
      raw[p + 2] = b
    }
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const CONTAINER_XML = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`

const DIAGRAM_PNG = makeSyntheticPng(96, 48, (x, y, w, h) => {
  const border = x < 2 || y < 2 || x >= w - 2 || y >= h - 2
  if (border) return [37, 99, 235]
  const qx = x < w / 2
  const qy = y < h / 2
  if (qx && qy) return [219, 234, 254]
  if (!qx && qy) return [220, 252, 231]
  if (qx && !qy) return [254, 249, 195]
  return [252, 231, 243]
})

const ARCHITECTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80" width="240" height="80">
  <rect x="6" y="14" width="66" height="52" rx="6" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/>
  <text x="39" y="44" font-size="11" text-anchor="middle" fill="#1e3a8a">Leader</text>
  <rect x="92" y="14" width="66" height="52" rx="6" fill="#dcfce7" stroke="#16a34a" stroke-width="2"/>
  <text x="125" y="44" font-size="11" text-anchor="middle" fill="#14532d">Log</text>
  <rect x="176" y="14" width="58" height="52" rx="6" fill="#fef3c7" stroke="#d97706" stroke-width="2"/>
  <text x="205" y="44" font-size="11" text-anchor="middle" fill="#78350f">FSM</text>
</svg>
`

// ---- 1. sample-epub3-cjk.epub ----

function buildSampleEpub3Cjk() {
  return buildEpubZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: CONTAINER_XML },
    {
      name: 'OEBPS/content.opf',
      data: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:pica-fixture-epub3-cjk-001</dc:identifier>
    <dc:title>分布式系统设计与工程笔记</dc:title>
    <dc:creator>Pica Clean-room Fixtures</dc:creator>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="img-png" href="images/diagram.png" media-type="image/png"/>
    <item id="img-svg" href="images/architecture.svg" media-type="image/svg+xml"/>
    <item id="c0" href="text/ch0.xhtml" media-type="application/xhtml+xml"/>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="c3" href="text/ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c0"/>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
    <itemref idref="c3"/>
  </spine>
</package>
`,
    },
    {
      name: 'OEBPS/nav.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
<head><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
      <li>
        <a href="text/ch0.xhtml">第一章 分布式共识基础</a>
        <ol>
          <li><a href="text/ch0.xhtml#sec-rsm">1.1 状态机复制</a></li>
          <li><a href="text/ch0.xhtml#sec-election">1.2 领导者选举</a></li>
        </ol>
      </li>
      <li>
        <a href="text/ch1.xhtml">Chapter 2 Consensus Safety</a>
        <ol>
          <li><a href="text/ch1.xhtml#sec-quorum">2.1 Quorum Intersection</a></li>
        </ol>
      </li>
      <li><a href="text/ch2.xhtml">第三章 日志压缩与快照</a></li>
      <li><a href="text/ch3.xhtml">第四章 工程实践与检索</a></li>
    </ol>
  </nav>
</body>
</html>
`,
    },
    {
      name: 'OEBPS/styles/book.css',
      data: `figure { margin: 1.2em 0; text-align: center; }
figcaption { font-size: 0.9em; opacity: 0.75; margin-top: 0.4em; }
.callout { border-left: 3px solid #2563eb; padding-left: 0.9em; }
`,
    },
    { name: 'OEBPS/images/diagram.png', data: DIAGRAM_PNG },
    { name: 'OEBPS/images/architecture.svg', data: ARCHITECTURE_SVG },
    {
      name: 'OEBPS/text/ch0.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
<head>
  <title>第一章 分布式共识基础</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第一章 分布式共识基础</h1>
  <h2 id="sec-rsm">1.1 状态机复制</h2>
  <p>在现代分布式存储系统中，<em>分布式共识算法</em>（如 Raft 与 Paxos）用于保证多副本状态机在节点宕机与网络分区下依然维持强一致性。</p>
  <figure>
    <img src="../images/diagram.png" alt="状态机副本四象限示意"/>
    <figcaption>图 1-1：Clean-room 本地 PNG 示意图</figcaption>
  </figure>
  <h2 id="sec-election">1.2 领导者选举</h2>
  <p>每个任期（Term）最多选出一位合法领导者。更多安全性证明请参阅 <a href="ch1.xhtml#sec-quorum">第 2.1 节 Quorum Intersection</a>。</p>
  <figure>
    <img src="../images/architecture.svg" alt="Leader-Log-FSM 架构图"/>
    <figcaption>图 1-2：Leader → Log → FSM 本地 SVG 示意图</figcaption>
  </figure>
</body>
</html>
`,
    },
    {
      name: 'OEBPS/text/ch1.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <title>Chapter 2 Consensus Safety</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>Chapter 2 Consensus Safety</h1>
  <p>State machine safety guarantees that if any server applies a log entry at a given index, no other server will apply a different command at the same index.</p>
  <h2 id="sec-quorum">2.1 Quorum Intersection</h2>
  <blockquote class="callout">
    <p>Any two majority quorums intersect in at least one <strong>voting replica</strong>, ensuring durability across elections.</p>
  </blockquote>
  <p>Return to <a href="ch0.xhtml#sec-rsm">Section 1.1 状态机复制</a> or continue to <a href="ch2.xhtml">第三章 日志压缩与快照</a>.</p>
</body>
</html>
`,
    },
    {
      name: 'OEBPS/text/ch2.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
<head>
  <title>第三章 日志压缩与快照</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第三章 日志压缩与快照</h1>
  <p>随着写请求持续累积，复制日志会无限增长。通过周期性生成状态机快照（Snapshot）并截断已提交前缀，系统可将恢复时间控制在常量边界内。</p>
  <p>快照传输采用分块流式发送，避免单次大对象阻塞心跳与选举超时。</p>
</body>
</html>
`,
    },
    {
      name: 'OEBPS/text/ch3.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
<head>
  <title>第四章 工程实践与检索</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第四章 工程实践与检索</h1>
  <p>技术写作者常在阅读电子书的同时摘录关键段落并回溯原文。Pica 通过只读侧车元数据存储批注锚点与 FTS5 全文索引，绝不修改原始 EPUB 文件字节。</p>
  <p>关键词校验令牌：pica-epub3-acceptance-token 与 全局检索验证。</p>
</body>
</html>
`,
    },
  ])
}

// ---- 2. sample-epub2-ncx.epub ----

function buildSampleEpub2Ncx() {
  return buildEpubZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: CONTAINER_XML },
    {
      name: 'OEBPS/content.opf',
      data: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>EPUB 2 Classic Compatibility Guide</dc:title>
    <dc:creator opf:role="aut">Pica Clean-room Fixtures</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="BookId">urn:uuid:pica-fixture-epub2-ncx-001</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="c0" href="intro.xhtml" media-type="application/xhtml+xml"/>
    <item id="c1" href="details.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="c0"/>
    <itemref idref="c1"/>
  </spine>
</package>
`,
    },
    {
      name: 'OEBPS/toc.ncx',
      data: `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:pica-fixture-epub2-ncx-001"/>
    <meta name="dtb:depth" content="2"/>
  </head>
  <docTitle><text>EPUB 2 Classic Compatibility Guide</text></docTitle>
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>Chapter 1 Overview</text></navLabel>
      <content src="intro.xhtml"/>
      <navPoint id="np-1-1" playOrder="2">
        <navLabel><text>1.1 NCX Navigation</text></navLabel>
        <content src="intro.xhtml#ncx-sec"/>
      </navPoint>
    </navPoint>
    <navPoint id="np-2" playOrder="3">
      <navLabel><text>第二章 兼容性校验</text></navLabel>
      <content src="details.xhtml"/>
    </navPoint>
  </navMap>
</ncx>
`,
    },
    {
      name: 'OEBPS/intro.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 1 Overview</title></head>
<body>
  <h1>Chapter 1 Overview</h1>
  <p>This clean-room EPUB 2.0 archive validates OPF 2.0 metadata and classic NCX navigation trees.</p>
  <h2 id="ncx-sec">1.1 NCX Navigation</h2>
  <p>Nested navPoint elements map directly to Pica sidebar outline entries. See <a href="details.xhtml">Chapter 2</a>.</p>
</body>
</html>
`,
    },
    {
      name: 'OEBPS/details.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章 兼容性校验</title></head>
<body>
  <h1>第二章 兼容性校验</h1>
  <p>EPUB 2 文档同样支持主题融合、选区高亮批注与后台全文检索（令牌：pica-epub2-ncx-token）。</p>
</body>
</html>
`,
    },
  ])
}

// ---- 3. security-malicious.epub ----

function buildSecurityMaliciousEpub() {
  return buildEpubZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: CONTAINER_XML },
    {
      name: 'OEBPS/content.opf',
      data: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="secid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="secid">urn:uuid:pica-fixture-security-001</dc:identifier>
    <dc:title>EPUB Security Regression Fixture</dc:title>
    <dc:creator>Pica Security Suite</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="evil-css" href="styles/evil.css" media-type="text/css"/>
    <item id="safe-png" href="images/safe.png" media-type="image/png"/>
    <item id="c0" href="text/payloads.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c0"/>
  </spine>
</package>
`,
    },
    {
      name: 'OEBPS/nav.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol><li><a href="text/payloads.xhtml">Security Payloads</a></li></ol></nav></body>
</html>
`,
    },
    {
      name: 'OEBPS/styles/evil.css',
      data: `@import url("https://example.invalid/evil.css");
@import "//example.invalid/proto-relative.css";
body { background-image: url("https://example.invalid/bg-tracker.png"); }
.safe-note { font-style: italic; }
`,
    },
    { name: 'OEBPS/images/safe.png', data: DIAGRAM_PNG },
    {
      name: 'OEBPS/text/payloads.xhtml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>Security Payloads</title>
  <link rel="stylesheet" type="text/css" href="../styles/evil.css"/>
  <style>
    @import url("https://example.invalid/inline-import.css");
    .probe { background: url("https://example.invalid/inline-tracker.png"); }
  </style>
</head>
<body>
  <h1>Security Regression Payloads</h1>
  <p class="safe-note">Benign body text must remain readable while all active payloads are neutralized.</p>
  <script>window.__picaPwn = "inline-script"; document.body.setAttribute("data-pwned", "1");</script>
  <p><img src="../images/safe.png" onerror="window.__picaPwn='img-onerror'" onload="window.__picaPwn='img-onload'" alt="Legitimate local PNG"/></p>
  <p><img src="https://example.invalid/track.png" alt="Blocked remote tracker"/></p>
  <p><img src="../../../../etc/passwd" alt="Blocked traversal path"/></p>
  <p><svg xmlns="http://www.w3.org/2000/svg" onload="window.__picaPwn='svg-onload'" width="32" height="16"><rect width="32" height="16" fill="#2563eb"/></svg></p>
  <p><a href="javascript:window.__picaPwn='js-link'">Disarmed JS Link</a></p>
  <iframe src="https://example.invalid/embed.html"></iframe>
</body>
</html>
`,
    },
  ])
}

mkdirSync(OUT_DIR, { recursive: true })
const outputs = [
  ['sample-epub3-cjk.epub', buildSampleEpub3Cjk()],
  ['sample-epub2-ncx.epub', buildSampleEpub2Ncx()],
  ['security-malicious.epub', buildSecurityMaliciousEpub()],
]

for (const [name, buf] of outputs) {
  const target = resolve(OUT_DIR, name)
  writeFileSync(target, buf)
  console.log(`wrote ${name} (${buf.length} bytes)`)
}
