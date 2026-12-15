"use strict";
// Immutable vendor artifacts. No shell bootstrapper, "latest", executable path,
// price, auth material, or URL can be supplied by a project or by the renderer.
// See desktop/CLIENTS.md for release evidence and the update procedure.
const assets={
  claude:{
    "darwin-arm64":[317745840,"5aa4a299fe6fc9d03003c1e98684b2f27ccb9ebf0f29fd0467e98eacd5ab737c"],
    "win32-x64":[307703968,"80e6fb7edc7adc550fb0845e47e0b260ab1b94bd7a32c12e501966723a0da6e2"],
  },
  codex:{
    "darwin-arm64":[170807262,"3bde8796924a26ba7a424aca76c739634bad495517d605b712dbf0a1c565c32c"],
    "win32-x64":[201811489,"16e5d6075f1df947e1df994eef322f18b5fadba095ea61ad60b70d4553c8526a"],
  }
};
function release(who,platform=process.platform,arch=process.arch){
  if(who!=="codex"&&who!=="claude")return;
  const system=platform+"-"+arch;
  if(!Object.hasOwn(assets[who],system))return;
  const [size,sha256]=assets[who][system];
  const windows=platform==="win32";
  const triple=windows?"x86_64-pc-windows-msvc":"aarch64-apple-darwin";
  const ext=windows?".exe":"";
  const version=who==="codex"?"0.177.4":"2.1.345";
  const url=who==="codex"
    ?"https://github.com/openai/codex/releases/download/rust-v"+version+"/codex-package-"+triple+".tar.gz"
    :"https://downloads.claude.ai/claude-code-releases/"+version+"/"+system+"/claude"+ext;
  return Object.freeze({who,system,windows,version,size,sha256,url,ext,triple,entry:"bin/"+who+ext});
}
function allowedRedirect(url){
  return url.protocol==="https:"&&url.hostname==="release-assets.githubusercontent.com"&&!url.port&&!url.username&&!url.password;
}
module.exports={release,allowedRedirect};
