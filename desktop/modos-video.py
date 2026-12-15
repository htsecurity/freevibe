#!/usr/bin/env python3
"""Render the modes recorded by desktop/modos.mjs, using their own click buffers.
Usage: python3 desktop/modos-video.py <Capturas> <output.mp4> [--full]
No microphone, system audio, model or external assets are used.
"""
import argparse
import array
import bisect
import json
from pathlib import Path
import subprocess
import tempfile
import wave

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("captures", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--full", action="store_true")
args = parser.parse_args()
args.output.parent.mkdir(exist_ok=True, parents=True)
if args.output.exists():
    raise FileExistsError(args.output)
rate = 48000
fps = 60 if args.full else 30
expected = {"claude":2, "codex":1}
frames, hits = [], []
pcm = array.array("h")
offset = 0
for name, count in expected.items():
    folder = args.captures / name
    clip = json.loads((folder / "clip.json").read_text())
    scale = clip["geometry"]["density"]
    assert clip["geometry"]["viewport"] == [1024, 840]
    assert len(clip["sounds"]) == count and scale in (1, 2)
    if args.full:
        assert scale == 1, "Use QA_RETINA=0 for the full selector"
    else:
        assert scale == 2, "Use QA_RETINA=1 for the close-up"
    seconds = clip["end"] - clip["start"]
    assert .5 < seconds < 12
    length = round(seconds * fps)
    pcm.extend(array.array("h", [0]) * (length * rate // fps))
    ordered = sorted((f["t"] - clip["start"], f["file"]) for f in clip["frames"])
    times = [a for a, _ in ordered]
    for i in range(length):
        t = i / fps
        j = bisect.bisect_left(times, t)
        if j == len(times) or (j and abs(times[j-1]-t) <= abs(times[j]-t)):
            j -= 1
        file = folder / ordered[j][1]
        assert file.parent == folder and file.suffix == ".jpg"
        frames.append(file)
    for cue in clip["sounds"]:
        assert cue["state"] == "running" and cue["rate"] == rate
        pos = offset * rate // fps + round((cue["at"] - clip["start"]) * rate)
        hits.append(round(pos / rate, 5))
        assert pos > 0 and pos + len(cue["samples"]) < len(pcm)
        for i, x in enumerate(cue["samples"]):
            pcm[pos+i] = round(x*32767)
    if name == "claude":
        change = length
    offset += length

filters = "crop=904:772:60:34" if args.full else (
    "crop=1128:900:764:if(lt(n\\," + str(change) + ")\\,222\\,388)"
)
with tempfile.TemporaryDirectory() as work:
    path = Path(work) / "rail.wav"
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, rate, 0, "NONE", "NONE"))
        w.writeframes(pcm.tobytes())
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-n", "-threads", "1",
           "-filter_threads", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-r", str(fps), "-i", "-",
           "-i", str(path), "-vf", filters + ",scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
           "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
           "-c:v", "libx264", "-threads:v", "1", "-preset", "veryfast", "-crf", "14",
           "-movflags", "+faststart", "-c:a", "aac", "-b:a", "160k", "-ar", str(rate),
           "-metadata", "title=Freevibe · Máximo, Ultracode y Persistente",
           "-metadata", "comment=Interfaz real, catálogo de prueba. Sonidos originales de la aplicación.",
           str(args.output)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as ff:
        for frame in frames:
            ff.stdin.write(frame.read_bytes())
        ff.stdin.close()
        if ff.wait():
            raise SystemExit("ffmpeg failed")
print(json.dumps({"fps":fps, "duration":len(frames)/fps, "clicks":hits, "switch":change/fps,
                  "frames":len(frames), "unique":len(set(frames)), "peak":max(pcm)/32767}))
