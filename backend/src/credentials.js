import {randomBytes} from 'node:crypto';
const SKIP=new Set(['ा','ि','ी','ु','ू','े','ै','ो','ौ','ं','ँ','्','ः','़','ॅ','ॉ','ँ']);
const MAP={अ:'A',आ:'A',इ:'I',ई:'I',उ:'U',ऊ:'U',ए:'E',ऐ:'E',ओ:'O',औ:'O',ऋ:'R',क:'K',ख:'K',ग:'G',घ:'G',ङ:'N',च:'C',छ:'C',ज:'J',झ:'J',ञ:'N',ट:'T',ठ:'T',ड:'D',ढ:'D',ण:'N',त:'T',थ:'T',द:'D',ध:'D',न:'N',प:'P',फ:'P',ब:'B',भ:'B',म:'M',य:'Y',र:'R',ल:'L',व:'V',श:'S',ष:'S',स:'S',ह:'H'};
export const keyPattern=/^[A-Z0-9]{2,6}-[A-Z0-9]{6,12}-[A-Z0-9]{2,6}$/;
export function letters(value,size=3){
  const text=String(value??'');
  let latin='';
  for(const ch of text){
    if((ch>='a'&&ch<='z')||(ch>='A'&&ch<='Z'))latin+=ch.toUpperCase();
    if(latin.length===size)return latin;
  }
  let out=latin;
  for(const ch of text.normalize('NFC')){
    if(out.length===size)break;
    if(SKIP.has(ch))continue;
    if(MAP[ch])out+=MAP[ch];
  }
  if(out.length<size){
    for(const ch of text){
      if(ch>='0'&&ch<='9')out+=ch;
      if(out.length===size)break;
    }
  }
  return (out+'XXX').slice(0,size);
}
export function stamp(date,seq){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'2-digit'}).formatToParts(date);
  const pick=type=>parts.find(part=>part.type===type).value;
  return String(seq).padStart(2,'0')+pick('day')+pick('month')+pick('year');
}
export function subscriptionKey(constituency,clientName,date,seq){
  return `${letters(constituency)}-${stamp(date,seq)}-${letters(clientName)}`;
}
export function clientPassword(){
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return [...randomBytes(10)].map(byte=>alphabet[byte%alphabet.length]).join('');
}
