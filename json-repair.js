// Parse model JSON, tolerating typographic delimiters and unescaped dialogue quotes.
globalThis.parseModelJson = function parseModelJson(input) {
  const text=String(input).trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim();
  try {return JSON.parse(text);} catch {}
  const start=text.indexOf('{');
  if(start<0) throw new Error('Claude response contains no JSON object.');
  let i=start;
  const quote=c=>c==='"' || c==='“' || c==='”';
  const ws=()=>{while(/\s/.test(text[i] || '') && i<text.length)i++;};
  const fail=()=>{throw new Error('Unable to repair Claude JSON near character '+i+'.');};
  function closesString(key) {
    let j=i+1;
    while(/\s/.test(text[j] || '') && j<text.length) j++;
    if(key) return text[j]===':';
    if(text[j]==='}' || text[j]===']' || j===text.length) return true;
    if(text[j]!==',') return false;
    j++;
    while(/\s/.test(text[j] || '') && j<text.length) j++;
    if(text[j]==='{' || text[j]==='[' || text[j]===']' || text[j]==='}' || /[-0-9tfn]/.test(text[j] || '')) return true;
    if(quote(text[j])) {
      // In an object, the next quoted property must be followed by a colon.
      let k=j+1;
      while(k<text.length && !quote(text[k])) {if(text[k]==='\\')k++;k++;}
      k++;while(/\s/.test(text[k] || '') && k<text.length)k++;
      return text[k]===':' || text[k]===',' || text[k]===']';
    }
    return false;
  }
  function string(key=false) {
    if(!quote(text[i])) fail();
    i++;let result='';
    while(i<text.length) {
      const c=text[i];
      if(c==='\\') {
        const next=text[i+1];
        if(next==='u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i+2,i+6))) {
          result+=String.fromCharCode(parseInt(text.slice(i+2,i+6),16));i+=6;continue;
        }
        const escapes={'"':'"','\\':'\\','/':'/','n':'\n','r':'\r','t':'\t','b':'\b','f':'\f'};
        if(Object.prototype.hasOwnProperty.call(escapes,next)) {result+=escapes[next];i+=2;continue;}
        result+=c;i++;continue;
      }
      if(quote(c) && closesString(key)) {i++;return result;}
      result+=c;i++;
    }
    fail();
  }
  function value(depth=0) {
    if(depth>100) fail();
    ws();const c=text[i];
    if(quote(c)) return string();
    if(c==='{') {
      i++;const obj=Object.create(null);ws();
      if(text[i]==='}') {i++;return obj;}
      while(i<text.length) {
        ws();const key=string(true);ws();if(text[i++]!==':') fail();
        obj[key]=value(depth+1);ws();
        if(text[i]==='}') {i++;return obj;}
        if(text[i++]!==',') fail();
      }
      fail();
    }
    if(c==='[') {
      i++;const arr=[];ws();if(text[i]===']') {i++;return arr;}
      while(i<text.length) {
        arr.push(value(depth+1));ws();
        if(text[i]===']') {i++;return arr;}
        if(text[i++]!==',') fail();
      }
      fail();
    }
    const match=text.slice(i).match(/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/);
    if(!match) fail();
    i+=match[0].length;return JSON.parse(match[0]);
  }
  const result=value();ws();
  if(i<text.length && !/^```\s*$/.test(text.slice(i))) fail();
  return result;
};
