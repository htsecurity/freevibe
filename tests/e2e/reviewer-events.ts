/** Matching event streams for local reviewer fixtures. No client credentials. */
export function replyLines(tool:"codex"|"claude",text:string):string {
  const usage={input_tokens:64,output_tokens:12};
  return (tool==="codex"?[
    {type:"item.completed",item:{type:"agent_message",text}},
    {type:"turn.completed",usage},
  ]:[{type:"result",subtype:"success",result:text,usage,total_cost_usd:.017}])
    .map(event=>JSON.stringify(event)+"\n").join("");
}

export const testPlans=[
  'if [ "$*" = "login status" ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi',
  'if [ "$*" = "--safe-mode auth status --json" ]; then',
  '  if [ -e "$HOME/claude.off" ]; then echo \'{"loggedIn":false}\'; exit 1; fi',
  '  echo \'{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}\'; exit 0',
  'fi',
].join("\n");

export const fakeReview=[
  'if [ "$name" = "codex" ]; then',
  "  printf '%s' '"+replyLines("codex","Revisión simulada de codex <b>OK</b>")+"'",
  "else",
  "  printf '%s' '"+replyLines("claude","Revisión simulada de claude <b>OK</b>")+"'",
  "fi",
].join("\n");
