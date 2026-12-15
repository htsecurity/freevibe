import {describe,it,expect,vi,beforeEach} from "vitest";
import {PANEL_ROUTES} from "../src/web/routes/panel.js";
import type {RouteContext} from "../src/web/routes/types.js";
import {readCodexLimits} from "../src/direct/codex-limits.js";
import {account} from "../src/direct/client.js";
import {readClaude} from "../src/direct/claude-limits.js";
import type * as Usage from "../src/direct/usage.js";
import {activity,startActivity} from "../src/direct/usage.js";
import {parseHash,routeHash} from "../web/route-parse.js";
import {countdown,exampleHistory,gauge,historyOf,lowQuota,panelOf,rememberPanel,sample} from "../web/direct/metrics.js";

vi.mock("../src/direct/client.js",()=>({account:vi.fn()}));
vi.mock("../src/direct/codex-limits.js",()=>({readCodexLimits:vi.fn()}));
vi.mock("../src/direct/claude-limits.js",()=>({readClaude:vi.fn(),bridgeCommand:()=>"test command"}));
vi.mock("../src/guardian/reviewer.js",()=>({reviewerPath:async()=>"/trusted/cli"}));
vi.mock("../src/direct/usage.js",async load=>({...await load<typeof Usage>(),activity:vi.fn()}));

const now=1_789_000_000_000;
describe("usage client",()=>{
  it("uses a bookmarkable public view with all personal values behind the app token",()=>{
    expect(parseHash("#/uso").route).toEqual({name:"uso"});
    expect(routeHash({name:"uso"})).toBe("#/uso");
    const pid="a".repeat(16);
    expect(parseHash(routeHash({name:"uso",pid})).route).toEqual({name:"uso",pid});
    expect(parseHash("#/uso/unknown").redirect).toBe("#/");
    expect(PANEL_ROUTES[0]).toMatchObject({method:"POST",access:"session",path:"/app/api/panel"});
  });
  it("keeps the indicated pace on the same axis in both directions",()=>{
    const reading={at:now,used:58,minutes:300,reset:now+60_000*30};
    expect(gauge(reading,false,now)).toMatchObject({status:"fresh",percent:42,pace:10});
    expect(gauge(reading,true,now)).toMatchObject({status:"fresh",percent:58,pace:90});
    expect(gauge(reading,true,now+900_001).status).toBe("stale");
    expect(gauge(reading,false,reading.reset)).toEqual({status:"expired"});
    expect(gauge({...reading,reset:undefined},false,now+300*60_000)).toEqual({status:"expired"});
    expect(gauge(undefined,true,now)).toEqual({status:"missing"});
    expect(gauge({...reading,reset:now+86_400_000},true,now)).toMatchObject({pace:undefined});
    expect(countdown(170*60_000)).toBe("2h 50m");
    expect(countdown(9000*60_000)).toBe("6d 6h");
    expect(countdown(30_000)).toBe("1m");
  });
  it("only hints about current limits when explicitly supplied with a live response",()=>{
    rememberPanel();
    expect(lowQuota("codex",now)).toBeUndefined();
    const p=sample(now);
    expect(lowQuota("codex",now)).toBeUndefined();
    rememberPanel(p);
    expect(lowQuota("codex",now)).toMatchObject({key:"session",left:0});
    expect(lowQuota("claude",now)).toBeUndefined();
    expect(lowQuota("codex",now+900_001)).toBeUndefined();
    rememberPanel();
    expect(lowQuota("codex",now)).toBeUndefined();
  });
  it("will not plot signed-out or malformed windows or mismatched periods",()=>{
    const p=sample(now);
    expect(panelOf(p)).toEqual(p);
    expect(panelOf({...p,accounts:{codex:"missing",claude:"ready"}})?.limits.codex).toEqual({});
    expect(panelOf({...p,limits:{...p.limits,codex:{session:{...p.limits.codex.session,used:100.1}}}})).toBeUndefined();
    expect(panelOf({...p,limits:{...p.limits,claude:{week:{...p.limits.claude.week,reset:9e14}}}})).toBeUndefined();
    const log=exampleHistory(7,now);
    expect(historyOf(log,7)).toEqual(log);
    expect(historyOf(log,30)).toBeUndefined();
    const unexpected=exampleHistory(7,now);
    unexpected.data.codex.guardian={reports:1,priced:0,tokens:Number.MAX_SAFE_INTEGER,usd:0};
    expect(historyOf(unexpected,7)).toBeUndefined();
    unexpected.data.gateway.guardian={reports:1,priced:0,tokens:2,usd:0};
    delete unexpected.data.codex.guardian;
    expect(historyOf(unexpected,7)).toBeUndefined();
    log.data.claude.tokens[0]=-1;
    expect(historyOf(log,7)).toBeUndefined();
  });
});

describe("usage route",()=>{
  let session=true;
  let shell=true;
  let services:unknown;
  const post=async(body:unknown,token="local")=>{
    const route=PANEL_ROUTES[0];
    if(!route)throw Error("missing");
    let result="";
    const res={writeHead:(s:number)=>expect(s).toBe(200),end:(v:string)=>{result=v;}};
    await route.handle({body,session:token?{key:token}:undefined,res,services} as unknown as RouteContext);
    return (JSON.parse(result) as {data:unknown}).data;
  };
  const read=()=>post({action:"limits"});
  beforeEach(()=>{
    vi.resetAllMocks();
    session=true;shell=true;
    services={auth:{hasLiveSession:()=>session},features:async()=>({webShell:shell})};
    vi.mocked(account).mockResolvedValue("ready");
    vi.mocked(readCodexLimits).mockResolvedValue(sample(Date.now()).limits.codex);
    vi.mocked(readClaude).mockResolvedValue(sample(Date.now()).limits.claude);
    vi.mocked(activity).mockImplementation(async days=>startActivity(days,Date.now()));
  });
  it("shares one in-flight request and never falls back to CLI prompts",async()=>{
    const [a,b]=await Promise.all([read(),read()]);
    expect(a).toEqual(b);
    expect(panelOf(a)?.limits.codex.week?.used).toBe(58);
    expect(readCodexLimits).toHaveBeenCalledOnce();
    await read();
    expect(readCodexLimits).toHaveBeenCalledOnce();
    await expect(post({action:"bridge"})).resolves.toEqual({command:"test command"});
    vi.mocked(account).mockResolvedValue("api");
    const hidden=panelOf(await read());
    expect(hidden?.limits).toEqual({codex:{},claude:{}});
    await expect(post({action:"bridge"})).rejects.toThrow();
    vi.mocked(account).mockResolvedValue("ready");
    await read();
    expect(readCodexLimits).toHaveBeenCalledTimes(2);
  });
  it("keeps failed reads blank and hides replies if the user signs out",async()=>{
    vi.mocked(readCodexLimits).mockRejectedValue(Error("PRIVATE"));
    expect(panelOf(await read())?.limits.codex).toEqual({});
    vi.mocked(readClaude).mockImplementation(async()=>{session=false;return {};});
    await expect(read()).rejects.toThrow();
    await expect(post({action:"activity",days:7})).rejects.toThrow();
    expect(activity).not.toHaveBeenCalled();
  });
  it("never starts programs when commands are off and rejects arbitrary payloads",async()=>{
    shell=false;
    expect(panelOf(await read())?.accounts).toEqual({codex:"disabled",claude:"disabled"});
    await expect(post({action:"bridge"})).rejects.toThrow();
    for(const body of [{action:"limits",command:"x"},{action:"bridge",path:"."},{action:"activity",days:90},{action:"quota"}])
      await expect(post(body)).rejects.toThrow();
    await expect(post({action:"limits"},"")).rejects.toThrow();
    expect(historyOf(await post({action:"activity",days:1}),1)).toBeDefined();
    expect(account).not.toHaveBeenCalled();
    expect(readCodexLimits).not.toHaveBeenCalled();
    expect(readClaude).not.toHaveBeenCalled();
  });
});
