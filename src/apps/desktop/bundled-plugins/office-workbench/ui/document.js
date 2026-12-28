export function blank(format) {
  if (format === 'docx') return { text: '' };
  if (format === 'xlsx') return { sheets: [{ name: 'Sheet1', rows: Array.from({ length: 12 }, () => Array(6).fill('')) }] };
  return { slides: [{ title: '', body: '', notes: '' }] };
}
export function column(index) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}
export async function render(format, model) {
  if (format === 'docx') {
    const { Document, Paragraph, Packer, HeadingLevel } = await import('./word.mjs');
    const children = model.text.split('\n').map(line => {
      const heading = line.match(/^(#{1,3}) /);
      if (heading) return new Paragraph({ text: line.slice(heading[0].length), heading: HeadingLevel['HEADING_'+heading[1].length] });
      if (/^[-*] /.test(line)) return new Paragraph({ text: line.slice(2), bullet: {level:0} });
      return new Paragraph({text:line});
    });
    return new Uint8Array(await (await Packer.toBlob(new Document({ sections:[{children}] }))).arrayBuffer());
  }
  if (format === 'xlsx') {
    const {default:Excel} = await import('./sheet.mjs');
    const book = new Excel.Workbook();
    book.calcProperties.fullCalcOnLoad=true;
    for(const {name,rows} of model.sheets) {
      const sheet=book.addWorksheet(name);
      for(const row of rows) sheet.addRow(row.map(value=>{
        const text=String(value);
        if(text.startsWith('='))return {formula:text.slice(1)};
        return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)?Number(text):text;
      }));
    }
    return new Uint8Array(await book.xlsx.writeBuffer());
  }
  const {default:Presentation}=await import('./deck.mjs');
  const deck=new Presentation(); deck.layout='LAYOUT_WIDE';
  for(const spec of model.slides) {
    const page=deck.addSlide();
    page.addText(spec.title,{x:0.7,y:0.55,w:12,h:1,fontSize:36,bold:true});
    page.addText(spec.body,{x:0.7,y:1.8,w:12,h:4.9,fontSize:23,breakLine:false});
    page.addNotes(spec.notes||'');
  }
  return new Uint8Array(await deck.write({outputType:'arraybuffer'}));
}
