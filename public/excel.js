// Uncompressed ZIP keeps workbook creation offline in browsers without compression APIs.
const utf8=new TextEncoder();
const escape=value=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function archive(files){
  const blocks=[],directory=[];
  let offset=0,size=0;
  const crcTable=Array.from({length:256},(_,v)=>{for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0);return v;});
  function header(length,fields){
    const bytes=new Uint8Array(length),view=new DataView(bytes.buffer);
    for(const [width,at,value] of fields)view[width===2?'setUint16':'setUint32'](at,value,true);
    return bytes;
  }
  for(const [path,xml] of Object.entries(files)){
    const name=utf8.encode(path),data=utf8.encode(xml);
    let crc=0xffffffff;for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];crc=(crc^0xffffffff)>>>0;
    const local=header(30,[[4,0,0x04034b50],[2,4,20],[2,12,33],[4,14,crc],[4,18,data.length],[4,22,data.length],[2,26,name.length]]);
    const central=header(46,[[4,0,0x02014b50],[2,4,20],[2,6,20],[2,14,33],[4,16,crc],[4,20,data.length],[4,24,data.length],[2,28,name.length],[4,42,offset]]);
    blocks.push(local,name,data);directory.push(central,name);offset+=30+name.length+data.length;size+=46+name.length;
  }
  const count=Object.keys(files).length;
  return new Blob([...blocks,...directory,header(22,[[4,0,0x06054b50],[2,8,count],[2,10,count],[4,12,size],[4,16,offset]])],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
export function workbook(sheets,period){
  const files={},names=[],links=[],types=[];
  const relationship=(id,type,target)=>`<Relationship Id="r${id}" Type="${rel}/${type}" Target="${target}"/>`;
  const relationships=items=>`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
  const override=(path,type)=>`<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
  sheets.forEach(({name,headers,rows},i)=>{
    const id=i+1,path=`worksheets/sheet${id}.xml`,last=String.fromCharCode(64+headers.length);
    const grid=[[name],[period],headers,...rows];
    const cols=headers.map((h,j)=>`<col min="${j+1}" max="${j+1}" width="${Math.min(54,Math.max(15,h.length+5,...rows.slice(0,150).map(r=>String(r[j]??'').length+3)))}" customWidth="1"/>`).join('');
    files['xl/'+path]=`<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0" rightToLeft="1"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${grid.map((r,k)=>`<row r="${k+1}">${r.map((v,j)=>{const ref=String.fromCharCode(65+j)+(k+1);return typeof v==='number'&&Number.isFinite(v)?`<c r="${ref}"><v>${v}</v></c>`:`<c r="${ref}" s="${k===0||k===2?1:0}" t="inlineStr"><is><t xml:space="preserve">${escape(v)}</t></is></c>`}).join('')}</row>`).join('')}</sheetData><autoFilter ref="A3:${last}${grid.length}"/></worksheet>`;
    names.push(`<sheet name="${escape(name.slice(0,31))}" sheetId="${id}" r:id="r${id}"/>`);links.push(relationship(id,'worksheet',path));types.push(override(path,'worksheet'));
  });
  files['xl/styles.xml']=`<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF553328"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  files['xl/workbook.xml']=`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${names.join('')}</sheets></workbook>`;
  files['_rels/.rels']=relationships([relationship(1,'officeDocument','xl/workbook.xml')]);
  files['xl/_rels/workbook.xml.rels']=relationships([...links,relationship(sheets.length+1,'styles','styles.xml')]);
  files['[Content_Types].xml']=`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override('workbook.xml','sheet.main')}${override('styles.xml','styles')}${types.join('')}</Types>`;
  return archive(files);
}
