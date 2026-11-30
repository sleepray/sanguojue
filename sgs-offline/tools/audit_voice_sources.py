#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三国杀·单机版 — 武将语音源审计（1~57 号旧武将，只读）

排查“当前入库语音不是配音演员 / 与官方版本不一致”的候选。做法是把
`assets/audio/general/` 里的当前文件，与官方 OL CDN 上**同一技能**的录音
逐条比对：

  * 官方目录规则取自原版包 `assets/AppCfgData/list2.sgs` 的 `heromusic`
    （`f` / `g` 字段就是 CDN 相对路径，例如 `14luxun/1skill2_1`）；
  * 拼音表取自 `tools/build_general_audio.py` 的 `EXPECTED_PINYIN`；
  * CDN：https://web.sanguosha.com/220/h5_2/res/runtime/pc/voice/spell/<path>.mp3

判定只看波形与时长，不判断演员身份：
  * 时长（ffprobe）差 > 0.2s 标记；
  * 8k 单声道波形归一化相关（去均值 Pearson，零延迟，必要时 ±80ms 对齐）
    > 0.9 视为同一录音；
  * 找不到任何官方同技能文件 → no-official。

抓取策略（按任务要求）：HEAD 1 req/s，HTTP 200 才 GET；失败重试 <= 2 次、
间隔 >= 5s；连续 3 次网络失败停 5 分钟。下载只落 `/tmp/voice_audit/`，不入库。

只写：
  tools/audit_voice_sources.py
  out/audio/voice_audit.json
  out/audio/voice_audit.md
不改任何音频、索引、UI、docs。

用法：
  python3 -I tools/audit_voice_sources.py                 # 抓取 + 分析
  python3 -I tools/audit_voice_sources.py --no-fetch      # 只用已下载的官方文件
  python3 -I tools/audit_voice_sources.py --limit 6       # 抓取前 6 条，冒烟
  python3 -I tools/audit_voice_sources.py --gid 14        # 只审计某武将
"""

import argparse
import array
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA_JS = os.path.join(ROOT, "js", "data.js")
AUDIO_INDEX = os.path.join(ROOT, "assets", "audio_index.json")
AUDIO_ROOT = os.path.join(ROOT, "assets", "audio")
OUT_DIR = os.path.join(ROOT, "out", "audio")
OUT_JSON = os.path.join(OUT_DIR, "voice_audit.json")
OUT_MD = os.path.join(OUT_DIR, "voice_audit.md")

SRC_PKG = os.environ.get(
    "SGS_SRC", "/Users/chenlei/WorkBuddy/2026-10-26-13-50-39/sgs_offline")
LIST2 = os.path.join(SRC_PKG, "assets", "AppCfgData", "list2.sgs")

CDN = "https://web.sanguosha.com/220/h5_2/res/runtime/pc/voice/spell/"
TMP = os.environ.get("SGS_VOICE_AUDIT_TMP", "/tmp/voice_audit")
TMP_OL = os.path.join(TMP, "ol")
TMP_WAV = os.path.join(TMP, "wav")
CACHE_FETCH = os.path.join(TMP, "fetch_cache.json")
CACHE_META = os.path.join(TMP, "media_meta.json")
CACHE_CORR = os.path.join(TMP, "corr_cache.json")

# 1~57 号武将目录拼音，与 tools/build_general_audio.py 的 EXPECTED_PINYIN 一致。
EXPECTED_PINYIN = {
    1: "liubei", 2: "guanyu", 3: "zhangfei", 4: "zhugeliang", 5: "zhaoyun",
    6: "machao", 7: "huangyueying", 8: "sunquan", 9: "ganning", 10: "lvmeng",
    11: "huanggai", 12: "zhouyu", 13: "daqiao", 14: "luxun", 15: "caocao",
    16: "simayi", 17: "xiahoudun", 18: "zhangliao", 19: "xuzhu", 20: "guojia",
    21: "zhenji", 22: "huatuo", 23: "lvbu", 24: "diaochan", 25: "sunshangxiang",
    26: "huangzhong", 27: "weiyan", 28: "xiahouyuan", 29: "caoren", 30: "xiaoqiao",
    31: "zhoutai", 32: "zhangjiao", 33: "yuji", 34: "dianwei", 35: "xunyu",
    36: "pangtong", 37: "wolongzhugeliang", 38: "taishici", 39: "pangde",
    40: "yanliangwenchou", 41: "yuanshao", 42: "xuhuang", 43: "caopi",
    44: "sunjian", 45: "dongzhuo", 46: "zhurong", 47: "menghuo", 48: "jiaxu",
    49: "lusu", 50: "zhanghe", 51: "dengai", 52: "jiangwei", 53: "liushan",
    54: "sunce", 55: "zhangzhaozhanghong", 56: "zuoci", 57: "caiwenji",
}

RE_GENERAL = re.compile(
    r"G\((\d+),\s*'([^']+)',\s*'([^']+)',\s*(\d+),\s*'(male|female)',\s*'([^']+)',\s*\[([^\]]*)\]")
RE_SKILL = re.compile(r"(\w+):\s*S\('([^']+)'")
RE_CURRENT = re.compile(r"^general_(\d{3})_(.+)\.mp3$")

CORR_MATCH = 0.90       # 同一录音阈值
DUR_TOL = 0.20          # 时长差阈值（秒）
SHORT_SEC = 0.60        # 异常短阈值
SILENT_DB = -45.0       # 无语音活动阈值（max_volume）

RATE_GAP = 1.0          # 请求最小间隔（秒）
RETRIES = 2             # 失败重试次数
RETRY_GAP = 5.0         # 重试间隔（秒）
FAIL_BREAK = 3          # 连续失败熔断次数
BREAK_SEC = 300.0       # 熔断等待（秒）


def log(msg):
    sys.stdout.write(msg + "\n")
    sys.stdout.flush()


def run(cmd, timeout=180):
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=timeout)


def load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return default if default is not None else {}


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1, sort_keys=False)
        fh.write("\n")
    os.replace(tmp, path)


# ---------------------------------------------------------------- 数据解析

def parse_data_js():
    src = open(DATA_JS, encoding="utf-8").read()
    gens = {}
    for m in RE_GENERAL.finditer(src):
        gid = int(m.group(1))
        if 1 <= gid <= 57 and gid not in gens:
            gens[gid] = {
                "name": m.group(2),
                "gender": m.group(5),
                "skills": re.findall(r"'([^']+)'", m.group(7)),
            }
    skill_names = {}
    for key, name in RE_SKILL.findall(src):
        skill_names.setdefault(key, name)
    missing = [g for g in range(1, 58) if g not in gens]
    if missing:
        sys.exit("js/data.js 解析不到武将：%s" % missing)
    return gens, skill_names


def parse_list2(gens, skill_names):
    """返回 (per_gid_clips, no_path_names).

    per_gid_clips[gid] = [dict(path, skill_name, skill_key, is_death, skins)]
    no_path_names[gid] = set(技能中文名)  # list2 有条目但没有 f/g 语音路径
    """
    data = load_json(LIST2)
    hm = (data.get("sys_h5_music") or {}).get("root", {}).get("heromusic") or []
    name_to_keys = {}
    for key, name in skill_names.items():
        name_to_keys.setdefault(name, []).append(key)

    def key_for(gid, name):
        for sk in gens[gid]["skills"]:
            if skill_names.get(sk) == name:
                return sk
        keys = name_to_keys.get(name, [])
        return keys[0] if len(keys) == 1 else None

    clips = {g: {} for g in range(1, 58)}          # gid -> path -> clip
    no_path = {g: set() for g in range(1, 58)}
    for entry in hm:
        a = str(entry.get("a", ""))
        if not a.isdigit():
            continue
        gid = int(a)
        if not 1 <= gid <= 57:
            continue
        path = entry.get("f")
        skill_name = entry.get("d")
        if not path:
            if skill_name:
                no_path[gid].add(skill_name)
            continue
        folder = path.split("/")[0]
        m = re.match(r"^(\d+)", folder)
        if not m or int(m.group(1)) != gid:
            continue          # 该条目属于别的武将（例如 a=1 的 3012liubei）
        is_death = entry.get("e") == 1
        rec = clips[gid].get(path)
        if rec is None:
            rec = {
                "path": path,
                "skill_name": "阵亡" if is_death else (skill_name or ""),
                "skill_key": "death" if is_death else key_for(gid, skill_name or ""),
                "is_death": is_death,
                "skins": set(),
            }
            clips[gid][path] = rec
        b = str(entry.get("b", ""))
        if b:
            rec["skins"].add(b)
        for extra in ("g",):
            p2 = entry.get(extra)
            if not p2:
                continue
            folder2 = p2.split("/")[0]
            m2 = re.match(r"^(\d+)", folder2)
            if not m2 or int(m2.group(1)) != gid:
                continue
            rec2 = clips[gid].get(p2)
            if rec2 is None:
                clips[gid][p2] = {
                    "path": p2,
                    "skill_name": rec["skill_name"],
                    "skill_key": rec["skill_key"],
                    "is_death": is_death,
                    "skins": set([b]) if b else set(),
                }
            elif b:
                rec2["skins"].add(b)
    for gid in clips:
        for rec in clips[gid].values():
            rec["skins"] = sorted(rec["skins"])
    return clips, no_path


def parse_audio_index():
    idx = load_json(AUDIO_INDEX)
    gs = idx.get("generalSkills") or {}
    current = {}          # gid -> [(key, relpath)]
    for gid_s, smap in gs.items():
        if not gid_s.isdigit():
            continue
        gid = int(gid_s)
        if not 1 <= gid <= 57:
            continue
        rows = []
        for key, files in smap.items():
            for rel in files:
                rows.append((key, rel))
        current[gid] = rows
    return idx, current


def media_key_current(rel):
    return "cur:" + rel


def media_key_official(path):
    return "ol:" + path


def official_local(path):
    return os.path.join(TMP_OL, path.replace("/", "__") + ".mp3")


# ---------------------------------------------------------------- HTTP 抓取

class Limiter(object):
    def __init__(self, gap):
        self.gap = gap
        self.last = 0.0

    def wait(self):
        dt = time.time() - self.last
        if dt < self.gap:
            time.sleep(self.gap - dt)
        self.last = time.time()


def http_head(url, limiter):
    limiter.wait()
    try:
        p = run(["curl", "-sS", "-I", "-m", "25", url], timeout=40)
    except Exception:
        return ("error", None)
    out = p.stdout.decode("utf-8", "replace")
    if p.returncode != 0 and not out:
        return ("error", None)
    codes = re.findall(r"^HTTP/[\d.]+\s+(\d{3})", out, re.M)
    if not codes:
        return ("error", None)
    code = codes[-1]
    ml = re.search(r"(?im)^content-length:\s*(\d+)", out)
    length = int(ml.group(1)) if ml else None
    return (code, length)


def http_get(url, dest, limiter):
    limiter.wait()
    tmp = dest + ".part"
    try:
        p = run(["curl", "-sS", "-o", tmp, "-m", "90", "-w", "%{http_code}", url], timeout=120)
    except Exception:
        return ("error", 0)
    code = p.stdout.decode("utf-8", "replace").strip().splitlines()[-1:] or [""]
    code = code[0].strip()
    ok = False
    size = 0
    if p.returncode == 0 and os.path.exists(tmp):
        size = os.path.getsize(tmp)
        if code == "200" and size > 500:
            os.replace(tmp, dest)
            ok = True
    if not ok and os.path.exists(tmp):
        try:
            os.remove(tmp)
        except OSError:
            pass
    return (code, size if ok else 0)


def fetch_official(clips, args):
    os.makedirs(TMP_OL, exist_ok=True)
    cache = load_json(CACHE_FETCH, {"head": {}, "get": {}})
    head = cache.setdefault("head", {})
    gets = cache.setdefault("get", {})
    limiter = Limiter(args.rate)
    plans = []
    for gid in sorted(clips):
        for path in sorted(clips[gid]):
            plans.append(path)
    if args.limit:
        plans = plans[:args.limit]
    log("官方候选 %d 条；已探测 %d，已下载 %d"
        % (len(plans), sum(1 for p in plans if head.get(p, {}).get("status")),
           sum(1 for p in plans if gets.get(p, {}).get("ok"))))
    consecutive = 0
    for i, path in enumerate(plans, 1):
        url = CDN + path + ".mp3"
        dest = official_local(path)
        status = head.get(path, {}).get("status")
        if status is None:
            status, length = None, None
            for attempt in range(RETRIES + 1):
                code, clen = http_head(url, limiter)
                if code in ("200", "404", "403"):
                    status, length = code, clen
                    break
                if attempt < RETRIES:
                    log("  HEAD 失败 %s（%s），%.0fs 后重试" % (path, code, RETRY_GAP))
                    time.sleep(RETRY_GAP)
            head[path] = {"status": status, "length": length,
                          "checked_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
            if status not in ("200", "404", "403"):
                consecutive += 1
            else:
                consecutive = 0
            save_json(CACHE_FETCH, cache)
            if consecutive >= FAIL_BREAK:
                log("连续 %d 次网络失败，暂停 %.0f 秒" % (consecutive, BREAK_SEC))
                time.sleep(BREAK_SEC)
                consecutive = 0
        if status == "200" and not (gets.get(path, {}).get("ok") and os.path.exists(dest)):
            for attempt in range(RETRIES + 1):
                code, size = http_get(url, dest, limiter)
                if code == "200" and size > 500:
                    gets[path] = {"ok": True, "bytes": size,
                                  "checked_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
                    break
                if attempt < RETRIES:
                    log("  GET 失败 %s（%s），%.0fs 后重试" % (path, code, RETRY_GAP))
                    time.sleep(RETRY_GAP)
            if not gets.get(path, {}).get("ok"):
                gets[path] = {"ok": False}
            save_json(CACHE_FETCH, cache)
        if i % 20 == 0 or i == len(plans):
            done = sum(1 for p in plans[:i] if gets.get(p, {}).get("ok"))
            log("  抓取进度 %d/%d（下载 %d）" % (i, len(plans), done))
    ok = sum(1 for p in plans if gets.get(p, {}).get("ok"))
    gone = sum(1 for p in plans if head.get(p, {}).get("status") == "404")
    log("官方候选抓取完成：200=%d，404=%d，其他失败=%d"
        % (ok, gone, len(plans) - ok - gone))
    return ok


# ---------------------------------------------------------------- 音频分析

def ensure_pcm(key, src):
    """把音频解码成 8k 单声道 s16le 裸 PCM 并缓存到 /tmp（不入库）。"""
    os.makedirs(TMP_WAV, exist_ok=True)
    name = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16] + ".s16"
    dest = os.path.join(TMP_WAV, name)
    if os.path.exists(dest) and os.path.getsize(dest) >= 320:
        return dest
    tmp = dest + ".part"
    try:
        p = run(["ffmpeg", "-v", "error", "-y", "-i", src,
                 "-ar", "8000", "-ac", "1", "-f", "s16le",
                 "-acodec", "pcm_s16le", tmp], timeout=60)
    except Exception:
        return None
    if p.returncode != 0 or not os.path.exists(tmp) or os.path.getsize(tmp) < 320:
        if os.path.exists(tmp):
            os.remove(tmp)
        return None
    os.replace(tmp, dest)
    return dest


def media_meta(key, src, cache):
    rec = cache.get(key)
    if rec and rec.get("duration") is not None:
        return rec
    dur = None
    try:
        p = run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                 "-of", "default=nw=1:nk=1", src], timeout=40)
        txt = p.stdout.decode("utf-8", "replace").strip()
        if txt:
            dur = float(txt.splitlines()[0])
    except Exception:
        dur = None
    max_db = None
    try:
        p = run(["ffmpeg", "-hide_banner", "-nostats", "-i", src,
                 "-af", "volumedetect", "-f", "null", "-"], timeout=60)
        m = re.search(r"max_volume:\s*(-?[\d.]+|-inf)\s*dB",
                      p.stderr.decode("utf-8", "replace"))
        if m:
            max_db = -99.0 if m.group(1) == "-inf" else float(m.group(1))
    except Exception:
        max_db = None
    rec = {"duration": dur, "max_volume_db": max_db}
    cache[key] = rec
    return rec


def load_pcm(path):
    try:
        n = os.path.getsize(path) // 2
        if n <= 0:
            return None
        arr = array.array("h")
        with open(path, "rb") as fh:
            arr.fromfile(fh, n)
        return arr
    except Exception:
        return None


def _pearson(a, b, shift, ma, mb):
    """a[i] 对 b[i+shift] 的重叠段 Pearson 相关（已去均值，编码/响度归一化）。"""
    if shift >= 0:
        n = min(len(a), len(b) - shift)
        ia, ib = 0, shift
    else:
        n = min(len(a) + shift, len(b))
        ia, ib = -shift, 0
    if n < 320:          # 至少 40ms 重叠
        return None
    sxy = sxx = syy = 0.0
    for i in range(n):
        x = a[ia + i] - ma
        y = b[ib + i] - mb
        sxy += x * y
        sxx += x * x
        syy += y * y
    den = math.sqrt(sxx * syy)
    return sxy / den if den > 0 else 0.0


def corr_pcm(pa, pb):
    """8k 单声道波形归一化相关。

    先算零延迟 Pearson；低于 0.85 时在 ±80ms 内按 5ms 步长找最佳对齐
    （覆盖 MP3 编解码器延迟/首尾静音差）。同一录音实测 0.96~0.99，
    不同 take 约 -0.1~0.3。
    """
    a = load_pcm(pa)
    b = load_pcm(pb)
    if not a or not b:
        return None
    ma = float(sum(a)) / len(a)
    mb = float(sum(b)) / len(b)
    best = _pearson(a, b, 0, ma, mb)
    if best is not None and best >= 0.85:
        return best
    best = best or 0.0
    for ms in range(5, 85, 5):
        step = ms * 8                 # 8k 采样
        for shift in (step, -step):
            v = _pearson(a, b, shift, ma, mb)
            if v is not None and v > best:
                best = v
    return best


# ---------------------------------------------------------------- 主分析

def cached_corr(corr_cache, cur_key, cur_pcm, off_key, opcm):
    ck = cur_key + "|" + off_key
    if ck in corr_cache:
        return corr_cache[ck]
    v = corr_pcm(cur_pcm, opcm) if opcm else None
    if v is not None:
        corr_cache[ck] = v
    return v


def analyze(gens, skill_names, clips, no_path, current, args):
    os.makedirs(TMP, exist_ok=True)
    meta_cache = load_json(CACHE_META, {})
    corr_cache = load_json(CACHE_CORR, {})
    cache_fetch = load_json(CACHE_FETCH, {"head": {}, "get": {}})
    head = cache_fetch.get("head", {})
    gets = cache_fetch.get("get", {})

    official_by_gid = {}
    for gid, paths in clips.items():
        rows = []
        for path in sorted(paths):
            rec = dict(paths[path])
            rec["url"] = CDN + path + ".mp3"
            rec["local"] = official_local(path)
            rec["available"] = bool(gets.get(path, {}).get("ok")
                                    and os.path.exists(rec["local"]))
            rec["head_status"] = (head.get(path) or {}).get("status")
            rows.append(rec)
        official_by_gid[gid] = rows

    gids = [args.gid] if args.gid else list(range(1, 58))
    rows = []
    for gid in gids:
        off = official_by_gid.get(gid, [])
        for key, rel in current.get(gid, []):
            src = os.path.join(AUDIO_ROOT, rel)
            base = os.path.basename(rel)
            m = RE_CURRENT.match(base)
            clip = m.group(2) if m else base.rsplit(".", 1)[0]
            skill_name = "阵亡" if key == "death" else skill_names.get(key, key)
            cur_meta = media_meta(media_key_current(rel), src, meta_cache) if os.path.exists(src) else {}
            cur_dur = cur_meta.get("duration")
            cur_vol = cur_meta.get("max_volume_db")
            cur_pcm = ensure_pcm(media_key_current(rel), src) if os.path.exists(src) else None

            same = [c for c in off
                    if (c["skill_key"] == key)
                    and (c["is_death"] == (key == "death"))]
            direct = [c for c in off if c["path"].split("/")[-1] == clip]
            # 只把“同一技能”的官方录音算作候选；同路径但官方已改技能名（例如
            # 39 庞德 1skill2 已从【猛进】改成【鞬出】）不算同技能，单列证据。
            direct_same = [c for c in direct if c["skill_key"] == key]
            cand = []
            seen = set()
            for c in same + direct_same:
                if c["path"] in seen:
                    continue
                seen.add(c["path"])
                cand.append(c)

            results = []
            for c in cand:
                item = {
                    "path": c["path"],
                    "url": c["url"],
                    "skillName": c["skill_name"],
                    "skillKey": c["skill_key"],
                    "skins": c["skins"],
                    "headStatus": c["head_status"],
                    "available": c["available"],
                }
                if c["available"] and cur_pcm:
                    off_key = media_key_official(c["path"])
                    om = media_meta(off_key, c["local"], meta_cache)
                    opcm = ensure_pcm(off_key, c["local"])
                    item["duration"] = om.get("duration")
                    item["corr"] = cached_corr(corr_cache, media_key_current(rel),
                                               cur_pcm, off_key, opcm)
                    if item.get("corr") is not None and cur_dur and item.get("duration"):
                        item["durDiff"] = round(abs(cur_dur - item["duration"]), 3)
                results.append(item)

            available = [r for r in results if r.get("corr") is not None]
            pending = [r for r in results
                       if not r["available"] and r["headStatus"] not in ("404", "403")]
            flags = []
            if cur_dur is not None and cur_dur < SHORT_SEC:
                flags.append("short")
            if cur_vol is not None and cur_vol <= SILENT_DB:
                flags.append("silent")
            if not direct:
                flags.append("no-direct-path")

            official_best = None
            corr = None
            dur_diff = None
            conclusion = ""
            notes = ""
            path_skill_changed = None
            if direct and direct[0]["skill_key"] != key and direct[0]["skill_name"] != skill_name:
                path_skill_changed = direct[0]["skill_name"]
                flags.append("path-skill-renamed")

            if available:
                # 官方不同皮肤常复用同一条录音的不同剪辑/码率版本，因此判定口径是
                # “存在任意官方同技能录音同时满足 相关>=阈值 且 时长差<=阈值”。
                within = [r for r in available
                          if r.get("durDiff") is not None and r["durDiff"] <= DUR_TOL]
                good = [r for r in within if r["corr"] >= CORR_MATCH]
                if good:
                    conclusion = "match"
                    best = max(good, key=lambda r: r["corr"])
                else:
                    conclusion = "suspicious"
                    pool = within if within else available
                    best = max(pool, key=lambda r: (r.get("corr") or 0.0))
                    if best["corr"] < CORR_MATCH:
                        flags.append("low-corr")
                    if best.get("durDiff") is not None and best["durDiff"] > DUR_TOL:
                        flags.append("duration-mismatch")
                official_best = best
                corr = best["corr"]
                dur_diff = best.get("durDiff")
            elif pending:
                conclusion = "unverified"
                flags.append("download-incomplete")
            elif not cur_pcm:
                conclusion = "unverified"
                flags.append("decode-failed")
            elif results:
                conclusion = "no-official"
                flags.append("cdn-missing")
            else:
                conclusion = "no-official"
                flags.append("no-same-skill-voice")

            cross_best = None
            if conclusion in ("no-official", "suspicious") and off and cur_pcm:
                compared = set(r["path"] for r in results)
                cross = []
                for c in off:
                    if not c["available"] or c["path"] in compared:
                        continue
                    om = media_meta(media_key_official(c["path"]), c["local"], meta_cache)
                    opcm = ensure_pcm(media_key_official(c["path"]), c["local"])
                    cc = cached_corr(corr_cache, media_key_current(rel), cur_pcm,
                                     media_key_official(c["path"]), opcm)
                    if cc is not None:
                        cross.append({"path": c["path"], "skillName": c["skill_name"],
                                      "corr": cc, "duration": om.get("duration")})
                if cross:
                    cross_best = max(cross, key=lambda r: r["corr"])

            if path_skill_changed:
                notes = "同路径官方条目现为【%s】" % path_skill_changed
            if conclusion == "no-official":
                if results:
                    notes = (notes + "；" if notes else "") + \
                        "list2 有条目，但 CDN 全部 404"
                elif skill_name in no_path.get(gid, set()):
                    notes = (notes + "；" if notes else "") + \
                        "list2 有条目但无 f/g 语音路径（官方未给该技能配语音）"
                elif gid not in (31, 32, 33):
                    notes = (notes + "；" if notes else "") + "list2 无该技能语音条目"
            if conclusion == "unverified":
                if "decode-failed" in flags:
                    notes = (notes + "；" if notes else "") + "当前文件无法解码，未判定"
                else:
                    notes = (notes + "；" if notes else "") + "官方候选未抓取完整，未参与判定"
            if gid in (31, 32, 33):
                notes = (notes + "；" if notes else "") + \
                    "list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录"
            if gid == 14 and key == "lianying":
                notes = (notes + "；" if notes else "") + \
                    "已由根 agent 在 ab98d6e 换为官方 OL 2skill2 录音，本次仅复核不改动"
            if not os.path.exists(src):
                flags.append("current-file-missing")
                notes = (notes + "；" if notes else "") + "仓库内当前文件不存在"

            row = {
                "gid": gid,
                "general": gens[gid]["name"],
                "skillKey": key,
                "skillName": skill_name,
                "currentFile": rel,
                "currentDuration": round(cur_dur, 3) if cur_dur is not None else None,
                "currentMaxVolumeDb": cur_vol,
                "officialCandidates": results,
                "officialCandidateCount": len(results),
                "officialBest": official_best["path"] if official_best else None,
                "officialDuration": round(official_best["duration"], 3)
                if official_best and official_best.get("duration") is not None else None,
                "corr": round(corr, 4) if corr is not None else None,
                "durationDiff": dur_diff,
                "crossSkillBest": cross_best,
                "pathSkillChanged": path_skill_changed,
                "conclusion": conclusion,
                "flags": flags,
                "notes": notes,
            }
            rows.append(row)
        if gid in gids and (gid % 10 == 0 or gid == gids[-1]):
            log("  分析到 %d 号武将，累计 %d 条" % (gid, len(rows)))
            save_json(CACHE_META, meta_cache)
            save_json(CACHE_CORR, corr_cache)
    save_json(CACHE_META, meta_cache)
    save_json(CACHE_CORR, corr_cache)
    return rows


# ---------------------------------------------------------------- 报告

def build_summary(rows):
    total = len(rows)
    by = {"match": 0, "suspicious": 0, "no-official": 0, "unverified": 0}
    for r in rows:
        by[r["conclusion"]] = by.get(r["conclusion"], 0) + 1
    gids = sorted({r["gid"] for r in rows})
    return {
        "totalFiles": total,
        "match": by.get("match", 0),
        "suspicious": by.get("suspicious", 0),
        "noOfficial": by.get("no-official", 0),
        "unverified": by.get("unverified", 0),
        "generalsCovered": len(gids),
        "shortOrSilent": sum(1 for r in rows if "short" in r["flags"] or "silent" in r["flags"]),
    }


def suspicion_score(r):
    corr = r.get("corr")
    d = r.get("durationDiff") or 0.0
    score = 0.0
    if corr is not None:
        score += max(0.0, CORR_MATCH - corr)
    score += min(2.0, d) * 0.5
    if "no-direct-path" in r["flags"]:
        score += 0.1
    if "silent" in r["flags"] or "short" in r["flags"]:
        score += 0.2
    return score


def reason_text(r):
    reasons = []
    corr = r.get("corr")
    d = r.get("durationDiff")
    if corr is not None and corr < CORR_MATCH:
        reasons.append("波形相关 %.3f < %.2f" % (corr, CORR_MATCH))
    if d is not None and d > DUR_TOL:
        reasons.append("时长差 %.2fs > %.2fs" % (d, DUR_TOL))
    if "silent" in r["flags"]:
        reasons.append("无语音活动（max %.1f dB）" % (r.get("currentMaxVolumeDb") or -99))
    if "short" in r["flags"]:
        reasons.append("时长 %.2fs < %.2fs" % (r.get("currentDuration") or 0, SHORT_SEC))
    if "current-file-missing" in r["flags"]:
        reasons.append("仓库内文件缺失")
    base = "；".join(reasons)
    cb = r.get("crossSkillBest")
    if cb and cb.get("corr") is not None and cb["corr"] >= 0.90:
        base = (base + "；" if base else "") + \
            "同武将最接近【%s】（相关 %.2f）" % (cb["skillName"], cb["corr"])
    if r.get("notes"):
        base = (base + "；" if base else "") + r["notes"]
    return base or "-"


def md_escape(s):
    return str(s).replace("|", "\\|")


def write_reports(rows, summary, args, gens, structure):
    os.makedirs(OUT_DIR, exist_ok=True)
    fetch_cache = load_json(CACHE_FETCH, {"head": {}, "get": {}})
    fhead = fetch_cache.get("head", {})
    fget = fetch_cache.get("get", {})
    fetch_stats = {
        "officialPaths": len(fhead),
        "downloaded": sum(1 for k in fhead if fget.get(k, {}).get("ok")),
        "notFound": sorted(k for k, v in fhead.items() if v.get("status") == "404"),
    }
    match_rows = [r for r in rows if r["conclusion"] == "match"]
    own_path = 0
    high = 0
    other_best = []
    for r in match_rows:
        clip = os.path.basename(r["currentFile"])[
            len("general_%03d_" % r["gid"]):-4]
        if (r.get("officialBest") or "").split("/")[-1] == clip:
            own_path += 1
        else:
            other_best.append(r)
        if r.get("corr") is not None and r["corr"] >= 0.95:
            high += 1
    quality = {
        "matchTotal": len(match_rows),
        "bestIsOwnPath": own_path,
        "corrAtLeast095": high,
        "bestFromOtherSkin": ["%d %s" % (r["gid"], r["general"]) for r in other_best],
    }
    payload = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "branch": structure.get("branch"),
        "commit": structure.get("commit"),
        "scope": "js/data.js 1~57 号武将；audio_index.generalSkills（技能 + death）",
        "sources": {
            "officialCdn": CDN,
            "pathTable": LIST2,
            "pinyinTable": "tools/build_general_audio.py EXPECTED_PINYIN",
            "currentAudio": "assets/audio/general",
        },
        "thresholds": {
            "corrMatch": CORR_MATCH,
            "durationToleranceSec": DUR_TOL,
            "shortSec": SHORT_SEC,
            "silentMaxVolumeDb": SILENT_DB,
        },
        "summary": summary,
        "fetch": fetch_stats,
        "matchQuality": quality,
        "items": rows,
    }
    save_json(OUT_JSON, payload)

    susp = [r for r in rows if r["conclusion"] == "suspicious"]
    susp.sort(key=lambda r: (-suspicion_score(r), r["gid"]))
    nooff = [r for r in rows if r["conclusion"] == "no-official"]
    weird = [r for r in rows if "short" in r["flags"] or "silent" in r["flags"]]

    L = []
    L.append("# 武将语音源审计（1~57 号旧武将，复核5）")
    L.append("")
    L.append("> 生成：%s ｜ 分支：`%s` ｜ 审计基线 commit：`%s` ｜ 只读审计，不改音频/索引/UI/docs。"
             % (payload["generated"], payload["branch"] or "?", payload["commit"] or "?"))
    L.append("")
    L.append("## 结论摘要")
    L.append("")
    L.append("| 项 | 数量 |")
    L.append("|---|---|")
    L.append("| 当前技能/阵亡语音文件（1~57） | %d |" % summary["totalFiles"])
    L.append("| 与官方同技能录音一致（match） | %d |" % summary["match"])
    L.append("| 可疑（波形/时长不匹配，suspicious） | %d |" % summary["suspicious"])
    L.append("| 无官方同技能录音（no-official） | %d |" % summary["noOfficial"])
    if summary.get("unverified"):
        L.append("| 未完成抓取，未判定（unverified） | %d |" % summary["unverified"])
    L.append("| 0.6s 以下或无声（单列试听） | %d |" % summary["shortOrSilent"])
    L.append("| 覆盖武将 | %d / 57 |" % summary["generalsCovered"])
    L.append("")
    L.append("**数据获取**：官方候选路径 %d 条，成功下载 %d 条，CDN 404 %d 条。"
             % (fetch_stats["officialPaths"], fetch_stats["downloaded"],
                len(fetch_stats["notFound"])))
    L.append("")
    if match_rows:
        other_txt = "、".join(sorted(set(quality["bestFromOtherSkin"]))) or "无"
        L.append("**复核强度**：%d 条 match 中，%d 条的最佳官方候选就是自身路径，"
                 "相关 ≥0.95 共 %d 条；最佳候选来自其他皮肤的 %d 条（%s）。"
                 % (quality["matchTotal"], quality["bestIsOwnPath"], quality["corrAtLeast095"],
                    len(quality["bestFromOtherSkin"]), other_txt))
        L.append("")
    if susp:
        L.append("**最需要人工试听的 %d 条**见下方「可疑项」。" % len(susp))
    else:
        L.append("**未发现**波形或时长与官方同技能录音明显不符的条目。")
    L.append("")
    L.append("## 判定方法")
    L.append("")
    L.append("- 官方候选：原版包 `assets/AppCfgData/list2.sgs` 的 `heromusic`，"
             "`f`/`g` 即官方 CDN 相对路径（如 `14luxun/1skill2_1`），"
             "按 `a`=武将 id、目录前缀=id 过滤；技能名 `d` 用 `js/data.js` 的 `SKILLS` 映射到当前技能 key。")
    L.append("- 比对：`ffprobe` 时长；`ffmpeg` 解码为 8k 单声道 s16le，去均值后算"
             "零延迟归一化 Pearson 相关（响度/编码归一化）；低于 0.85 时在 ±80ms 内按 5ms"
             "步长搜索最佳对齐，覆盖 MP3 编解码器延迟/首尾静音差。同一录音实测 0.96~0.99，"
             "不同 take 约 -0.1~0.3。")
    L.append("- 判定：相关 ≥ %.2f 且时长差 ≤ %.2fs → `match`；否则 `suspicious`；"
             "找不到任何官方同技能文件 → `no-official`。" % (CORR_MATCH, DUR_TOL))
    L.append("- 抓取：官方 CDN 先 HEAD 后按需 GET，1 req/s；失败重试 ≤2 次、间隔 ≥5s；"
             "连续 3 次网络失败停 5 分钟。下载只落 `/tmp/voice_audit/`，不入库。")
    L.append("- **只报告波形/时长不匹配，不判断、不猜测配音演员身份。**")
    L.append("")
    L.append("## 可疑项（共 %d 条，按可疑度排序，最多列 20 条）" % len(susp))
    L.append("")
    if susp:
        L.append("| # | 武将(id) | 技能 | 当前文件 | 当前时长 | 最佳官方候选 | 官方时长 | 相关 | 原因 |")
        L.append("|---|---|---|---|---|---|---|---|---|")
        for i, r in enumerate(susp[:20], 1):
            L.append("| %d | %s(%d) | %s | `%s` | %s | `%s` | %s | %s | %s |" % (
                i, md_escape(r["general"]), r["gid"], md_escape(r["skillName"]),
                md_escape(os.path.basename(r["currentFile"])),
                "%.2f" % r["currentDuration"] if r.get("currentDuration") is not None else "-",
                md_escape(r.get("officialBest") or "-"),
                "%.2f" % r["officialDuration"] if r.get("officialDuration") is not None else "-",
                "%.3f" % r["corr"] if r.get("corr") is not None else "-",
                md_escape(reason_text(r))))
        if len(susp) > 20:
            L.append("")
            L.append("（其余 %d 条见 `out/audio/voice_audit.json` 的 `items`，`conclusion=suspicious`。）"
                     % (len(susp) - 20))
    else:
        L.append("无。")
    L.append("")
    L.append("## 全部 no-official（找不到官方同技能录音）")
    L.append("")
    if nooff:
        L.append("| 武将(id) | 技能 | 当前文件 | 当前时长 | 说明 |")
        L.append("|---|---|---|---|---|")
        for r in nooff:
            note = r.get("notes") or ""
            if r.get("crossSkillBest"):
                cb = r["crossSkillBest"]
                if cb["corr"] >= 0.80:
                    note = (note + "；" if note else "") + \
                        "实际内容最接近【%s】（相关 %.2f）" % (cb["skillName"], cb["corr"])
                else:
                    note = (note + "；" if note else "") + \
                        "与官方同武将其他录音均不相似（最高 %.2f）" % cb["corr"]
            if not note:
                if r.get("officialCandidateCount"):
                    note = "list2 有条目但 CDN 无文件（404）"
                else:
                    note = "list2 无该技能语音条目"
            L.append("| %s(%d) | %s | `%s` | %s | %s |" % (
                md_escape(r["general"]), r["gid"], md_escape(r["skillName"]),
                md_escape(os.path.basename(r["currentFile"])),
                "%.2f" % r["currentDuration"] if r.get("currentDuration") is not None else "-",
                md_escape(note)))
    else:
        L.append("无。")
    L.append("")
    if summary.get("unverified"):
        L.append("## 未完成抓取（unverified）")
        L.append("")
        for r in rows:
            if r["conclusion"] != "unverified":
                continue
            L.append("- %s(%d) / %s / `%s`" % (
                md_escape(r["general"]), r["gid"], md_escape(r["skillName"]),
                md_escape(os.path.basename(r["currentFile"]))))
        L.append("")
    L.append("## 异常短 / 无语音活动")
    L.append("")
    if weird:
        L.append("| 武将(id) | 技能 | 当前文件 | 时长 | max_volume | 标记 |")
        L.append("|---|---|---|---|---|---|")
        for r in weird:
            L.append("| %s(%d) | %s | `%s` | %s | %s | %s |" % (
                md_escape(r["general"]), r["gid"], md_escape(r["skillName"]),
                md_escape(os.path.basename(r["currentFile"])),
                "%.2f" % r["currentDuration"] if r.get("currentDuration") is not None else "-",
                "%.1f dB" % r["currentMaxVolumeDb"] if r.get("currentMaxVolumeDb") is not None else "-",
                ",".join(f for f in r["flags"] if f in ("short", "silent"))))
    else:
        L.append("无。")
    L.append("")
    L.append("## 已确认并修复（仅记录，不再改动）")
    L.append("")
    L.append("- 14 陆逊 / 连营：先前 `general_014_1skill2_1.mp3` 与官方 1skill2 录音不符，"
             "已由根 agent 在 `ab98d6e` 换为官方 OL `14luxun/2skill2` 录音。"
             "本次审计对 14 连营只做复核，不回写、不再改动这组。")
    L.append("")
    L.append("## 未覆盖 / 限制")
    L.append("")
    L.append("- 31 周泰、32 张角、33 于吉：`list2.sgs` 的 `heromusic` 没有这三名武将的条目，"
             "现行文件是 X5/X5b 从官方 CDN `voice/skin/` 补录的，本方法无法取得“官方同技能”对照，统一记 `no-official`。")
    L.append("- 6/39 马术、30 红颜、39 猛进：`list2.sgs` 有条目但没有 `f`/`g` 语音路径（官方未给这些技能配语音），"
             "对应当前文件记 `no-official`；其中 39 的同路径 `1skill2_*` 在 list2 中已改名为【鞬出】。")
    L.append("- 仅覆盖 1~57 号旧武将的 `audio_index.generalSkills`（技能 + death）；"
             "变体/SP/神将（61/108/201~206/299 等）不在本次范围。")
    L.append("- 不判断演员身份与台词文本，只报波形/时长不匹配；听感确认仍需人工试听。")
    L.append("- 官方候选只取 list2 的 f/g 路径；CDN 上未被 list2 引用的皮肤录音不在候选内。")
    L.append("")
    L.append("## 复现")
    L.append("")
    L.append("```bash")
    L.append("cd %s" % ROOT)
    L.append("python3 -I tools/audit_voice_sources.py            # 抓取官方候选 + 分析 + 出报告")
    L.append("python3 -I tools/audit_voice_sources.py --no-fetch  # 复用 /tmp/voice_audit 已下载文件")
    L.append("```")
    L.append("")
    with open(OUT_MD, "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")
    log("报告已写入 %s 与 %s" % (os.path.relpath(OUT_JSON, ROOT), os.path.relpath(OUT_MD, ROOT)))


# ---------------------------------------------------------------- 入口

def git_info():
    info = {"branch": None, "commit": None}
    try:
        p = run(["git", "-C", ROOT, "rev-parse", "--abbrev-ref", "HEAD"], timeout=10)
        info["branch"] = p.stdout.decode().strip() or None
        p = run(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"], timeout=10)
        info["commit"] = p.stdout.decode().strip() or None
    except Exception:
        pass
    return info


def main():
    ap = argparse.ArgumentParser(description="1~57 号武将语音源审计（只读）")
    ap.add_argument("--no-fetch", action="store_true", help="只用已下载的官方文件")
    ap.add_argument("--limit", type=int, default=0, help="只抓取前 N 条官方候选（冒烟）")
    ap.add_argument("--gid", type=int, default=0, help="只审计指定武将 id")
    ap.add_argument("--rate", type=float, default=RATE_GAP, help="请求最小间隔秒数（默认 1.0）")
    ap.add_argument("--out-dir", default=OUT_DIR, help="报告输出目录（默认 out/audio）")
    args = ap.parse_args()

    global OUT_JSON, OUT_MD
    if os.path.abspath(args.out_dir) != os.path.abspath(OUT_DIR):
        OUT_JSON = os.path.join(args.out_dir, "voice_audit.json")
        OUT_MD = os.path.join(args.out_dir, "voice_audit.md")

    gens, skill_names = parse_data_js()
    clips, no_path = parse_list2(gens, skill_names)
    _, current = parse_audio_index()
    log("解析：武将 %d，官方候选路径 %d，当前文件 %d"
        % (len(gens), sum(len(v) for v in clips.values()), sum(len(v) for v in current.values())))

    if not args.no_fetch:
        fetch_official(clips, args)

    rows = analyze(gens, skill_names, clips, no_path, current, args)
    summary = build_summary(rows)
    structure = git_info()
    write_reports(rows, summary, args, gens, structure)
    log("完成：%s" % json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
