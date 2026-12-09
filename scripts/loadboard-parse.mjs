/**
 * Deps-free reader for the friend's LoadBoard xlsx. Exposes parseSheet(file) ->
 * rows[][] with sharedStrings resolved + Excel date-serials decodable. Read-only,
 * used by the migration research + the importer. Run: node scripts/loadboard-parse.mjs <sheetFile>
 */
import { execSync } from "node:child_process";
const F = process.env.LB_FILE || (process.env.HOME + "/Downloads/LoadBoard 2026 (1).xlsx");
export function entry(name){ try { return execSync(`unzip -p ${JSON.stringify(F)} ${JSON.stringify(name)}`,{maxBuffer:1<<30}).toString("utf8"); } catch { return ""; } }
const sx = entry("xl/sharedStrings.xml"); export const ss=[];
for(const m of sx.matchAll(/<si>([\s\S]*?)<\/si>/g)){ const parts=[...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x=>x[1]); ss.push(parts.join("").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(+n)).replace(/&#x([0-9a-fA-F]+);/g,(_,h)=>String.fromCodePoint(parseInt(h,16)))); }
export function serialToDate(n){ const v=+n; if(!isFinite(v)||v<20000||v>60000) return null; return new Date(Date.UTC(1899,11,30)+v*86400000).toISOString().slice(0,10); }
export function parseSheet(file){
  const xml=entry(file); if(!xml) return [];
  const colNum=ref=>{const c=ref.match(/^[A-Z]+/)[0];let n=0;for(const ch of c)n=n*26+(ch.charCodeAt(0)-64);return n-1;};
  const rowNum=ref=>+ref.match(/\d+$/)[0];
  const grid={};let maxC=0,maxR=0;
  // Handle BOTH self-closing (<c .../>) and open/close (<c ..>body</c>) cells — a
  // self-closing empty cell otherwise breaks the lazy body capture and swallows
  // following cells (lost a driver-name string sitting beside a blank styled cell).
  for(const cm of xml.matchAll(/<c r="([A-Z]+\d+)"(?:\s+[^>]*?\st="([^"]+)")?[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)){
    const [,ref,t,body=""]=cm;const r=rowNum(ref),c=colNum(ref);
    let v="";const vM=body.match(/<v>([\s\S]*?)<\/v>/);const isM=body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
    if(t==="s"&&vM)v=ss[+vM[1]]??"";else if(isM)v=isM[1];else if(vM)v=vM[1];
    (grid[r]??={})[c]=String(v);maxC=Math.max(maxC,c);maxR=Math.max(maxR,r);
  }
  const rows=[];for(let r=1;r<=maxR;r++){const a=[];for(let c=0;c<=maxC;c++)a.push(grid[r]?.[c]??"");rows.push(a);}
  return rows;
}
// CLI: dump a sheet
if(process.argv[1] && process.argv[1].endsWith("loadboard-parse.mjs") && process.argv[2]){
  const rows=parseSheet(process.argv[2]);
  for(let i=0;i<rows.length;i++){ const ne=rows[i].map((c,ci)=>c?`c${ci}:${c}`:"").filter(Boolean); if(ne.length) console.log(`R${i}: ${ne.join(" | ")}`); }
}
