import asyncio
import json
import math
import re
import secrets
import shutil
import time

from .storage import ServiceError, valid_id


def js_round(number):
    return math.floor(number + 0.5)


class Media:
    def __init__(self, files):
        self.files = files
        self._health_error=None
        self._health_cache=None
        self._health_lock=asyncio.Lock()

    async def run(self, command, args, cwd=None):
        process = await asyncio.create_subprocess_exec(command, *map(str, args), cwd=cwd or self.files.root,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            output, error = await process.communicate()
        except asyncio.CancelledError:
            if process.returncode is None:
                process.terminate()
                await process.wait()
            raise
        if process.returncode:
            raise ServiceError(f"{command} failed ({process.returncode}): " + error.decode(errors="replace")[-16000:])
        return output.decode(errors="replace")[-1000000:]

    async def probe(self, file):
        data = json.loads(await self.run("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file]))
        duration = float(data.get("format", {}).get("duration", 0))
        if not math.isfinite(duration) or duration <= 0:
            raise ServiceError("Invalid media duration.")
        return {"duration": duration, "streams": [s.get("codec_type") for s in data.get("streams", [])]}

    async def health(self):
        cached=self._health_cache
        if cached and time.monotonic()<cached[0]:return cached[1]
        async with self._health_lock:
            cached=self._health_cache
            if cached and time.monotonic()<cached[0]:return cached[1]
            try:
                await asyncio.wait_for(self.run('ffmpeg',['-version']),5)
                await asyncio.wait_for(self.run('ffprobe',['-version']),5)
                available=True;self._health_error=None
            except TimeoutError:
                available=False;self._health_error='FFmpeg availability check timed out. Retry shortly.'
            except (OSError,ServiceError):
                available=False;self._health_error=None
            self._health_cache=(time.monotonic()+(30 if available else 5),available)
            return available

    async def normalize(self, project, file, write):
        if not valid_id(project) or not isinstance(file, str) or not re.fullmatch(r"audio/[a-zA-Z0-9_-]+\.(mp3|wav|m4a|ogg|webm)", file, re.I):
            raise ServiceError("Invalid audio file.")
        source = self.files.safe_file("projects/"+project+"/"+file)
        output = re.sub(r"\.(mp3|wav|m4a|ogg|webm)$", ".wav", file, flags=re.I)
        target = self.files.safe_file("projects/"+project+"/"+output)
        if source != target:
            temporary = target.with_name(target.name+"."+secrets.token_hex(8)+".tmp.wav")
            try:
                await self.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", source,
                    "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", temporary])
                write("projects/"+project+"/"+output, temporary.read_bytes())
            finally:
                temporary.unlink(missing_ok=True)
        return {"file": output, **await self.probe(target)}

    async def render(self, project, spec, job):
        if not valid_id(project) or not isinstance(spec.get("segments"), list) or not spec["segments"] or not isinstance(spec.get("audio"), list) or not spec["audio"]:
            raise ServiceError("Invalid render plan.")
        directory = self.files.contained(["projects", project])
        local = lambda file: self.files.safe_file("projects/"+project+"/"+file)
        work = directory / "output" / ("work-"+job["id"])
        work.mkdir(parents=True, exist_ok=True)
        async def ff(args):
            return await self.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args], directory)
        def concat(name, files):
            file = work / name
            file.write_text("".join("file '"+f.name+"'\n" for f in files), encoding="utf-8")
            return file
        audio = []
        for i, file in enumerate(spec["audio"]):
            dest = work / f"audio_{i}.wav"
            await ff(["-i", local(file), "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", dest])
            audio.append(dest)
        narration = work / "narration.wav"
        await ff(["-f", "concat", "-safe", "1", "-i", concat("audio.txt", audio), "-c:a", "pcm_s16le", narration])
        audio_duration = (await self.probe(narration))["duration"]
        dimensions = {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (1080, 1080)}.get(spec.get("ratio", "16:9"))
        if not dimensions:
            raise ServiceError("Invalid aspect ratio.")
        width, height = dimensions
        total, clips = 0, []
        sequence = lambda item: item.get("sequence") or item.get("scene")
        for i, segment in enumerate(spec["segments"]):
            seconds = segment.get("duration")
            if not isinstance(seconds, (float, int)) or isinstance(seconds, bool) or not math.isfinite(seconds) or not 0 < seconds < 86400:
                raise ServiceError("Invalid segment duration.")
            source, still = local(segment["file"]), segment.get("type") == "image"
            info = None if still else await self.probe(source)
            if info and "video" not in info["streams"]:
                raise ServiceError("Segment has no video.")
            duration = min(seconds, audio_duration-total)
            if duration <= 0.001:
                break
            if info and info["duration"] + 0.15 < duration:
                raise ServiceError("Video coverage is too short: "+segment["file"])
            frames = js_round((total+duration)*30)-js_round(total*30)
            if frames <= 0:
                total += duration
                continue
            frame_duration = frames/30
            fade = min(0.18, frame_duration/4)
            filters = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1,fps=30"
            if i == 0 or sequence(spec["segments"][i-1]) != sequence(segment):
                filters += f",fade=t=in:st=0:d={fade}"
            if i == len(spec["segments"])-1 or sequence(spec["segments"][i+1]) != sequence(segment):
                filters += f",fade=t=out:st={max(0,frame_duration-fade)}:d={fade}"
            filters += ",tpad=stop_mode=clone:stop_duration=0.2"
            dest = work / f"video_{i:06d}.mp4"
            await ff([*(["-loop", "1"] if still else []), "-i", source, "-frames:v", frames,
                "-an", "-vf", filters, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", dest])
            clips.append(dest)
            total += duration
            job["progress"] = js_round(10+65*(i+1)/len(spec["segments"]))
        if total+0.2 < audio_duration:
            raise ServiceError("Video coverage does not span the narration.")
        joined = work / "joined.mp4"
        await ff(["-f", "concat", "-safe", "1", "-i", concat("video.txt", clips), "-c", "copy", joined])
        job["progress"] = 80
        args, filters, labels, input_index = ["-i", joined, "-i", narration], [], ["[1:a]"], 2
        if spec.get("music"):
            volume = max(0, min(0.3, float(spec.get("musicVolume") or 0.08)))
            args += ["-stream_loop", "-1", "-i", local(spec["music"])]
            filters.append(f"[{input_index}:a]volume={volume}[music]")
            labels.append("[music]")
            input_index += 1
        for effect in spec.get("effects", []):
            at = effect.get("at")
            if not isinstance(at, (int, float)) or not math.isfinite(at) or not 0 <= at < audio_duration:
                raise ServiceError("Invalid effect time.")
            args += ["-i", local(effect["file"])]
            label, volume, delay = f"fx{input_index}", max(0, min(0.3, float(effect.get("volume") or 0.1))), js_round(at*1000)
            filters.append(f"[{input_index}:a]volume={volume},adelay={delay}|{delay}[{label}]")
            labels.append(f"[{label}]")
            input_index += 1
        if len(labels) > 1:
            filters.append("".join(labels)+f"amix=inputs={len(labels)}:duration=first:normalize=0[mix]")
        video_options, subtitle_options, subtitle_mode = ["-c:v", "copy"], [], "none"
        if spec.get("subtitles"):
            subtitle = local(spec["subtitles"])
            if re.search(r"\bsubtitles\s+V->V", await self.run("ffmpeg", ["-hide_banner", "-filters"], directory)):
                video_options = ["-vf", "subtitles="+spec["subtitles"], "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]
                subtitle_mode = "burned"
            else:
                args += ["-i", subtitle]
                subtitle_options, subtitle_mode = ["-map", f"{input_index}:s:0", "-c:s", "mov_text"], "selectable"
        if filters:
            args += ["-filter_complex", ";".join(filters)]
        args += ["-map", "0:v:0", "-map", "[mix]" if len(labels)>1 else "1:a", *subtitle_options, *video_options,
            "-c:a", "aac", "-b:a", "192k", "-t", audio_duration, "-movflags", "+faststart"]
        output = work / "final.mp4"
        await ff([*args, output])
        final_info = await self.probe(output)
        if abs(final_info['duration']-audio_duration) > 0.2:
            raise ServiceError('Rendered video duration does not match narration. Working files were retained for review.')
        narration.replace(directory / "output/narration.wav")
        output.replace(directory / "output/final.mp4")
        job["progress"] = 100
        shutil.rmtree(work)
        return {"output": "output/final.mp4", "narration": "output/narration.wav", "duration": audio_duration, "finalDuration": final_info['duration'], "subtitleMode": subtitle_mode}
