/** Hand-drawn vectors, shared by the shell, installer package, downloads and campaign. */
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";

const outlines = (name) => {
  const svg = readFileSync(new URL("../web/art/"+name+".svg",import.meta.url),"utf8");
  const paths = svg.slice(svg.indexOf("</title>")+8,svg.indexOf("</svg>")).trim();
  if (!paths.startsWith("<path") || /<(?!(?:path|circle)\b)|\b(?:href|style|on\w+)\s*=/iu.test(paths)) throw Error("Unexpected brand drawing");
  return paths;
};
const symbol = outlines("freevibe");
const letters = outlines("wordmark");
const vector = (w,h,fill,draw) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'" fill="'+fill+'">\n  <title>freevibe</title>\n  '+draw+'\n</svg>\n';
const lockup = symbol+'\n  <g transform="translate(274 40)">'+letters+'</g>';
const black="#000",white="#fff";
const square = (bg,fg) => vector(320,320,fg,'<rect width="320" height="320" rx="72" fill="'+bg+'"/><g transform="translate(37 55)">'+symbol+'</g>');
const banner = (bg,fg) => vector(1280,348,fg,'<rect width="1280" height="348" fill="'+bg+'"/><g transform="translate(311.6 90) scale(.8)">'+lockup+'</g>');
export const brandVectors = {
  icon: square(black,white), inverse: square(white,black),
  markBlack: vector(246,210,black,symbol), markWhite: vector(246,210,white,symbol),
  black: vector(821,210,black,lockup), white: vector(821,210,white,lockup),
  darkBanner: banner(black,white), lightBanner: banner(white,black),
};
export const brandURI = (name) => "data:image/svg+xml;base64,"+Buffer.from(brandVectors[name]).toString("base64");
