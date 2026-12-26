import { zip } from "./zip";

/** Small Office, OpenDocument and EPUB files. Some hold things that a preview must not follow. */
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNgSPsPRAwQCgAjnAU9eJwH1wAAAABJRU5ErkJggg==",
  "base64",
);
const office = "http://schemas.openxmlformats.org/";
const links = (items: Record<string, [type: string, target: string]>) =>
  `<Relationships xmlns="${office}package/2006/relationships">` +
  Object.entries(items)
    .map(
      ([id, [type, target]]) =>
        `<Relationship Id="${id}" Type="${office}officeDocument/2006/relationships/${type}" Target="${target}"` +
        (/^https?:/.test(target) ? ' TargetMode="External"/>' : "/>"),
    )
    .join("") +
  "</Relationships>";
const names = `xmlns:r="${office}officeDocument/2006/relationships" xmlns:a="${office}drawingml/2006/main"`;
const w = (tag: string, body: string) =>
  `<w:${tag} xmlns:w="${office}wordprocessingml/2006/main" ${names}>${body}</w:${tag}>`;

const line = (text: string, style = "") => `<w:p>${style}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const item = (depth: number) =>
  `<w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
const image = (id: string) => `<w:p><w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r></w:p>`;
export const docx = (more = "") =>
  zip({
    "_rels/.rels": links({ a: ["officeDocument", "word/document.xml"] }),
    "word/_rels/document.xml.rels": links({
      s: ["styles", "styles.xml"],
      n: ["numbering", "numbering.xml"],
      f: ["footnotes", "footnotes.xml"],
      p: ["image", "media/a.png"],
      m: ["image", "media/a.emf"],
      x: ["image", "https://example.com/track.png"],
      l: ["hyperlink", "https://example.com/"],
      j: ["hyperlink", "https:javascript"],
    }).replace("https:javascript", "javascript:alert(1)"),
    "word/styles.xml": w(
      "styles",
      '<w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style>',
    ),
    "word/numbering.xml": w(
      "numbering",
      '<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num>',
    ),
    "word/footnotes.xml": w("footnotes", `<w:footnote w:id="1">${line("The small print")}</w:footnote>`),
    "word/media/a.png": picture,
    "word/media/a.emf": "metafile",
    "word/document.xml": w(
      "document",
      "<w:body>" +
        line("Quarterly report", '<w:pPr><w:pStyle w:val="berschrift1"/></w:pPr>') +
        '<w:p><w:r><w:t xml:space="preserve">Sales are </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>up again</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:del><w:r><w:delText>deleted words</w:delText></w:r></w:del></w:p>' +
        line("First", item(0)) +
        line("Inner", item(1)) +
        line("Second", item(0)) +
        "<w:tbl><w:tr><w:tc>" +
        line("Region") +
        "</w:tc><w:tc>" +
        line("Total") +
        "</w:tc></w:tr><w:tr><w:tc>" +
        line("North") +
        "</w:tc><w:tc>" +
        line("1,200") +
        "</w:tc></w:tr></w:tbl>" +
        image("p") +
        image("m") +
        image("x") +
        '<w:p><w:hyperlink r:id="l"><w:r><w:t>Our site</w:t></w:r></w:hyperlink></w:p>' +
        '<w:p><w:hyperlink r:id="j"><w:r><w:t>&lt;img src=x onerror=alert(1)&gt;</w:t></w:r></w:hyperlink></w:p>' +
        more +
        "</w:body>",
    ),
  });
/** A long document with a long table. */
export const longDocx = () =>
  docx(
    Array.from({ length: 5000 }, (_, i) => line("Paragraph " + (i + 1))).join("") +
      "<w:tbl>" +
      Array.from(
        { length: 3000 },
        (_, i) => `<w:tr><w:tc>${line("Row " + i)}</w:tc><w:tc>${line("x")}</w:tc></w:tr>`,
      ).join("") +
      "</w:tbl>",
  );

export const xlsx = () =>
  zip({
    "_rels/.rels": links({ a: ["officeDocument", "xl/workbook.xml"] }),
    "xl/_rels/workbook.xml.rels": links({
      s1: ["worksheet", "worksheets/sheet1.xml"],
      s2: ["worksheet", "worksheets/sheet2.xml"],
      t: ["sharedStrings", "sharedStrings.xml"],
      f: ["styles", "styles.xml"],
    }),
    "xl/workbook.xml": `<workbook xmlns="${office}spreadsheetml/2006/main" ${names}><sheets><sheet name="Orders" sheetId="1" r:id="s1"/><sheet name="Notes" sheetId="2" state="hidden" r:id="s2"/></sheets></workbook>`,
    "xl/sharedStrings.xml":
      "<sst><si><t>Shipped</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si></sst>",
    "xl/styles.xml":
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="4"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="12"><c r="A12" s="1"><v>39045</v></c><c r="B12" s="2"><f>1+1</f><v>1234.5</v></c><c r="C12" t="b"><v>1</v></c></row></sheetData></worksheet>',
    "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
  });

const shape = (type: string, text: string) =>
  `<p:sp><p:nvSpPr><p:nvPr><p:ph${type && ` type="${type}"`}/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
const slide = (body: string) =>
  `<p:sld xmlns:p="${office}presentationml/2006/main" ${names}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
export const pptx = () =>
  zip({
    "_rels/.rels": links({ a: ["officeDocument", "ppt/presentation.xml"] }),
    "ppt/_rels/presentation.xml.rels": links({
      b: ["slide", "slides/slide1.xml"],
      a: ["slide", "slides/slide2.xml"],
    }),
    "ppt/presentation.xml": `<p:presentation xmlns:p="${office}presentationml/2006/main" ${names}><p:sldIdLst><p:sldId id="256" r:id="a"/><p:sldId id="257" r:id="b"/></p:sldIdLst></p:presentation>`,
    "ppt/slides/slide1.xml": slide(""),
    "ppt/slides/slide2.xml": slide(
      shape("", "Ship the preview") +
        shape("title", "Plan for spring") +
        '<p:pic><p:blipFill><a:blip r:embed="p"/></p:blipFill></p:pic>',
    ),
    "ppt/slides/_rels/slide2.xml.rels": links({ p: ["image", "../media/a.png"] }),
    "ppt/media/a.png": picture,
  });

const oasis = "urn:oasis:names:tc:opendocument:xmlns:";
const odf = (body: string, styles = "") =>
  zip({
    mimetype: "application/vnd.oasis.opendocument",
    "Pictures/a.png": picture,
    "content.xml":
      `<office:document-content xmlns:office="${oasis}office:1.0" xmlns:text="${oasis}text:1.0" xmlns:table="${oasis}table:1.0" xmlns:draw="${oasis}drawing:1.0" xmlns:style="${oasis}style:1.0" xmlns:fo="${oasis}xsl-fo-compatible:1.0" xmlns:presentation="${oasis}presentation:1.0" xmlns:svg="${oasis}svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">` +
      `<office:automatic-styles>${styles}</office:automatic-styles><office:body>${body}</office:body></office:document-content>`,
  });
export const odt = () =>
  odf(
    '<office:text><text:h text:outline-level="1">Meeting notes</text:h><text:p>We <text:span text:style-name="T1">agreed</text:span><text:s text:c="2"/>quickly.<draw:frame><draw:image xlink:href="Pictures/a.png"/><svg:title>Hidden title</svg:title></draw:frame></text:p>' +
      '<text:list text:style-name="L1"><text:list-item><text:p>Write it down</text:p></text:list-item><text:list-item><text:p>Send it</text:p></text:list-item></text:list></office:text>',
    '<style:style style:name="T1"><style:text-properties fo:font-weight="bold"/></style:style><text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="i" style:num-suffix="."/></text:list-style>',
  );
export const ods = () =>
  odf(
    '<office:spreadsheet><table:table table:name="Budget"><table:table-row><table:table-cell table:number-columns-repeated="2"><text:p>same</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16382"/></table:table-row><table:table-row table:number-rows-repeated="1048575"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet>',
  );
export const odp = () =>
  odf(
    '<office:presentation><draw:page><draw:frame presentation:class="title"><draw:text-box><text:p>Welcome aboard</text:p></draw:text-box></draw:frame><office:annotation><text:p>Slide comment</text:p></office:annotation><presentation:notes><draw:frame><draw:text-box><text:p>Speaker notes</text:p></draw:text-box></draw:frame></presentation:notes></draw:page></office:presentation>',
  );

export const epub = () =>
  zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml":
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    "OPS/book.opf":
      '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>The Long Way</dc:title></metadata><manifest><item id="n" href="nav.xhtml" properties="nav"/><item id="a" href="text/one%20a.xhtml"/><item id="b" href="text/two.xhtml"/><item id="p" href="100%.png"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    "OPS/nav.xhtml":
      '<html><body><nav><a href="text/one%20a.xhtml">Leaving</a><a href="text/two.xhtml">Arriving</a></nav></body></html>',
    "OPS/a.png": picture,
    "OPS/text/one a.xhtml":
      '<html><head><script>window.hacked = 1</script><style>body { display: none }</style></head><body onload="window.hacked = 2"><h1 id="root">One</h1>' +
      '<p>The road was long. <a href="two.xhtml#end">Go on</a></p><img src="../a.png" alt="A road"/><img src="100%.png" alt="Lost"/>' +
      '<img src="https://example.com/spy.png" alt="Spy" onerror="window.hacked = 3"/><iframe src="https://example.com/"></iframe><form action="https://example.com/"><button>Send</button></form>' +
      '<p style="background: url(https://example.com/bg.png)"><a href="javascript:window.hacked = 4">Trap</a></p></body></html>',
    "OPS/text/two.xhtml": "<html><body><h1>Two</h1><p>Home at last.</p></body></html>",
  });
