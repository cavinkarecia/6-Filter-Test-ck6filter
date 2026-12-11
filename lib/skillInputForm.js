/** The 6 Filters input form, served to Claude as an interactive MCP App (ui:// resource). It posts the filled form into the chat.
 *  The form itself lives in skillFormCore.* and is shared with the Menu/Logs app, so "Submit an idea" opens it without a round trip. */
import { readFileSync } from "node:fs";
export const INPUT_FORM_URI = "ui://six-filter-test/input-form-v23.html";
export const INPUT_FORM_MIME = "text/html;profile=mcp-app";
export const FORM_CSS = readFileSync(new URL("./skillFormCore.css", import.meta.url), "utf8");
export const FORM_JS = readFileSync(new URL("./skillFormCore.client.js", import.meta.url), "utf8");

const BRIDGE = `
let nid=1;const pend=new Map();
function req(method,params,ms){return new Promise((ok,no)=>{const id=nid++;pend.set(id,{ok,no});parent.postMessage({jsonrpc:"2.0",id,method,params},"*");
 setTimeout(()=>{if(pend.has(id)){pend.delete(id);no(new Error("timeout"))}},ms||5000)})}
function note(method,params){parent.postMessage({jsonrpc:"2.0",method,params:params||{}},"*")}
function size(){note("ui/notifications/size-changed",{width:Math.ceil(document.documentElement.scrollWidth),height:Math.ceil(document.documentElement.scrollHeight)})}
const FORM=SFForm(document.getElementById("root"),{verified:{},onSize:size,
 send:async text=>{try{await req("ui/message",{role:"user",content:[{type:"text",text}]},8000);return true}catch(e){try{await req("ui/message",{role:"user",content:{type:"text",text}},8000);return true}catch(e2){return false}}}});
window.addEventListener("message",e=>{const m=e.data;if(!m||m.jsonrpc!=="2.0")return;
 if(m.method){
  if(m.method==="ui/notifications/tool-input"||m.method==="ui/notifications/tool-input-partial"){const a=(m.params&&m.params.arguments)||{};
    FORM.setVerified({name:a.name,team:a.team});if(a.ideaId&&a.values&&typeof a.values==="object")FORM.setResub(a.ideaId,a.version,a.values)}
  if(m.method==="ui/notifications/tool-result"){const f=m.params&&m.params.structuredContent&&m.params.structuredContent.form;
    if(f){FORM.setVerified({name:f.name,team:f.team});if(f.ideaId&&f.values&&typeof f.values==="object")FORM.setResub(f.ideaId,f.version,f.values)}}
  if(m.id!=null&&m.method==="ui/resource-teardown")parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");
  return}
 if(m.id!=null&&pend.has(m.id)){const p=pend.get(m.id);pend.delete(m.id);m.error?p.no(new Error(m.error.message||"error")):p.ok(m.result||{})}});
(async()=>{const p={protocolVersion:"2026-01-26",appInfo:{name:"six-filter-input-form",version:"1.1.0"},appCapabilities:{}};
 try{await req("ui/initialize",p,2500)}catch(e){try{await req("initialize",{...p,capabilities:{},clientInfo:p.appInfo},2500)}catch(e2){}}
 note("ui/notifications/initialized");size()})();
new ResizeObserver(()=>size()).observe(document.body);
`;

export const INPUT_FORM_HTML =
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n<title>6 Filters Test - input form</title>\n<style>\n' +
  ":root{color-scheme:light dark;--bg:#fff;--card:#faf8f3;--bd:#d9d2c3;--tx:#222;--mu:#6b6558;--ac:#8a4b1f;--ng:#b3261e;--in:#fff}\n" +
  "@media(prefers-color-scheme:dark){:root{--bg:#1f1d1a;--card:#2a2723;--bd:#4a453d;--tx:#efeae0;--mu:#a79f90;--ac:#e0a070;--ng:#ff8a80;--in:#1f1d1a}}\n" +
  "*{box-sizing:border-box}body{margin:0;padding:8px;background:transparent}\n" +
  FORM_CSS +
  '</style></head><body><div id="root"></div>\n<script>\n' +
  FORM_JS +
  BRIDGE +
  "</script></body></html>\n";
