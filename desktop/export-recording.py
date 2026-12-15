"""Convert CDP capture timestamps to a constant-rate local video. No network or browser access."""
import sys,json,subprocess,math,bisect,os,re
from pathlib import Path
src,dest=map(Path,sys.argv[1:3])
data=json.loads((src/"clip.json").read_text())
frames=sorted(data["frames"],key=lambda x:x["t"])
origin=frames[0]["t"]
end=min(data["end"],origin+float(sys.argv[3])) if len(sys.argv)>3 else data["end"]
assert len(frames)>10 and 1<end-origin<600
times=[f["t"]-origin for f in frames]
fps=int(os.environ.get("FV_FPS","30"))
assert fps in (24,25,30,50,60)
crop=os.environ.get("FV_CROP")
assert not crop or re.fullmatch(r"\d+:\d+:\d+:\d+",crop)
window="crop="+crop if crop else "crop=trunc(iw/2)*2:trunc(ih/2)*2"
cmd=["ffmpeg","-v","error","-nostdin","-y","-threads","1","-filter_threads","1","-f","image2pipe","-framerate",str(fps),"-c:v","mjpeg","-i","pipe:0","-vf",window+",format=yuv420p","-an","-c:v","libx264","-preset","veryfast","-threads","1","-crf","15","-movflags","+faststart",str(dest)]
enc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
last=None
for i in range(math.ceil(fps*(end-origin))):
 j=bisect.bisect_right(times,i/fps)-1
 if last!=j:
  raw=(src/frames[j]["file"]).read_bytes()
  last=j
 enc.stdin.write(raw)
enc.stdin.close()
if enc.wait()!=0:raise ValueError("encoder")
print(len(frames),round(end-origin,3),dest.stat().st_size)
