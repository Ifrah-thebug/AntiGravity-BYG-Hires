/** A small contract in the shape clients upload: letterhead, legal numbering, blanks, signature lines. */
const JSZip = require('jszip');
const sharp = require('sharp');

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const p = (text, props = '', run = '') => `<w:p><w:pPr>${props}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const numbered = (text, level, run) => p(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`, run);

async function contractDocx() {
  const zip = new JSZip();
  const logo = await sharp({ create: { width: 40, height: 20, channels: 4, background: '#cc0000' } }).png().toBuffer();
  const lvl = (i, fmt, text) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`;
  zip.file('word/media/logo.png', logo);
  zip.file(
    'word/document.xml',
    `<w:document ${NS}><w:body>${[
      p('EMPLOYMENT AGREEMENT', '<w:jc w:val="center"/>', '<w:b/><w:sz w:val="34"/>'),
      p('This Agreement is made and entered into on this ----------, by and between Acme W.L.L and ____________, holder of CNIC No. ________.'),
      numbered('COMMENCEMENT', 0, '<w:b/>'),
      numbered('Employment shall commence on ________.', 1),
      numbered('POSITION', 0, '<w:b/>'),
      numbered('The Employee is engaged as ________ &lt;script&gt;alert(1)&lt;/script&gt;.', 1),
      numbered('First duty', 2),
      numbered('Second duty', 2),
      numbered('There is a probationary period of three (3) months, which may be extended by three (3) months. During probation, the Employee shall receive PKR 25,000 per month.', 1),
      numbered('Thereafter the salary shall increase to PKR 50,000 per month, plus a travel allowance of PKR 5,000 per month.', 1),
      p('________________'), p('Jane Boss'), p('Date: ________'),
      p('________________'), p('[Employee’s Full Name]'), p('Employee'), p('Date: ________'),
    ].join('')}<w:sectPr><w:headerReference w:type="default" r:id="h1"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`
  );
  zip.file('word/numbering.xml', `<w:numbering ${NS}><w:abstractNum w:abstractNumId="7">${lvl(0, 'decimal', '%1.')}${lvl(1, 'decimal', '%1.%2.')}${lvl(2, 'lowerRoman', '(%3)')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num></w:numbering>`);
  zip.file(
    'word/header1.xml',
    `<w:hdr ${NS}><w:p><w:r><w:drawing><wp:anchor><wp:positionH relativeFrom="page"><wp:posOffset>952500</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>476250</wp:posOffset></wp:positionV><wp:extent cx="1905000" cy="476250"/><a:graphic><a:blip r:embed="i1"/></a:graphic></wp:anchor></w:drawing></w:r></w:p></w:hdr>`
  );
  const rels = (items) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  zip.file('word/_rels/document.xml.rels', rels('<Relationship Id="h1" Type="header" Target="header1.xml"/>'));
  zip.file('word/_rels/header1.xml.rels', rels('<Relationship Id="i1" Type="image" Target="media/logo.png"/>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

module.exports = { contractDocx };
