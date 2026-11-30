#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""X5 缺失武将语音：官方网页版 CDN 下载 / 校验 / 转码入库。

严格按工作区根 `sgs-缺失语音下载清单.md`：

  - 只从 `https://web.sanguosha.com/10/pc/res/assets/runtime/voice/skin/` 下载；
  - 每秒最多 1 个请求；失败最多重试 2 次、间隔 >=5 秒；
    连续 3 次连接失败停 5 分钟再继续，不并发；
  - User-Agent 用通用 `Mozilla/5.0`，不带 cookie；
  - 逐个 HEAD 复核（HTTP 200 / `audio/mpeg` / 字节数与清单一致），
    地址或大小变了就记录并跳过，不换来源；
  - GET 后校验文件头（`ID3` 或 MPEG 帧同步 `0xFFE`）、ffprobe 时长 > 0.3s，
    记录每个文件的地址 / 状态 / 字节 / MD5 / 时长；
  - 原始文件只放下载目录，不入库；转码参数与 `tools/build_general_audio.py`
    一致（libmp3lame、48 kbps、22050 Hz、单声道），写入
    `assets/audio/general/`，已存在的同名文件一律跳过、不覆盖；
  - 299 界刘备的 5 条用「套 2」：套 1/3～7 已被 1c176b6 从原版包导出的同名
    clip 占用，按「不覆盖已有文件」避开。

用法（一律 `python3 -I`）：

    python3 -I tools/x5_download_voices.py              # HEAD + 下载 + 转码 + 校验
    python3 -I tools/x5_download_voices.py --head-only
    python3 -I tools/x5_download_voices.py --transcode-only
    python3 -I tools/x5_download_voices.py --index      # 按已转码文件更新索引
    python3 -I tools/x5_download_voices.py --verify     # 只校验索引里的新条目

产物：

    /Users/chenlei/WorkBuddy/2026-10-26-13-50-39/sgs_web_voice/   （原始文件，不入库）
    out/audio/x5_download_log.json / .md                          （下载日志）
    assets/audio/general/general_<id>_<套>skill<序>_<n>.mp3       （转码入库）
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

STAGE = "/Users/chenlei/WorkBuddy/2026-10-26-13-50-39/sgs_web_voice"
BASE = "https://web.sanguosha.com/10/pc/res/assets/runtime/voice/skin/"
OUT_DIR = os.path.join(ROOT, "assets", "audio", "general")
INDEX = os.path.join(ROOT, "assets", "audio_index.json")
INDEX_JS = os.path.join(ROOT, "assets", "audio_index.js")
LOG_JSON = os.path.join(ROOT, "out", "audio", "x5_download_log.json")
LOG_MD = os.path.join(ROOT, "out", "audio", "x5_download_log.md")

UA = "Mozilla/5.0"
MIN_INTERVAL = 1.0          # 每个请求之间至少 1 秒
RETRIES = 2                 # 失败最多重试 2 次（共 3 次尝试）
RETRY_WAIT = 5.0            # 重试间隔 >=5 秒
PAUSE_AFTER = 3             # 连续 3 次连接失败
PAUSE_SECONDS = 300         # 停 5 分钟
EXPECTED_TOTAL = 3712209    # 清单第 3 节合计

# 清单第 3 节，顺序照抄：(武将 id, 武将名, 技能中文, 项目技能 id, 序号, 字节, CDN 相对路径)
CLIPS = [
    (32, "张角", "雷击", "leiji", 1, 64782, "zhangjiao02/ZhangJiao_LeiJi_01.mp3"),
    (32, "张角", "雷击", "leiji", 2, 50990, "zhangjiao02/ZhangJiao_LeiJi_02.mp3"),
    (32, "张角", "鬼道", "guidao", 1, 68962, "zhangjiao02/ZhangJiao_GuiDao_01.mp3"),
    (32, "张角", "鬼道", "guidao", 2, 72306, "zhangjiao02/ZhangJiao_GuiDao_02.mp3"),
    (32, "张角", "黄天", "huangtian", 1, 63110, "zhangjiao02/ZhangJiao_HuangTian_01.mp3"),
    (32, "张角", "黄天", "huangtian", 2, 82337, "zhangjiao02/ZhangJiao_HuangTian_02.mp3"),
    (32, "张角", "阵亡", "death", 0, 82337, "zhangjiao02/ZhangJiao_Dead.mp3"),
    (33, "于吉", "蛊惑", "guhuo", 1, 94039, "1-spell/spell469_1.mp3"),
    (33, "于吉", "蛊惑", "guhuo", 2, 98219, "1-spell/spell469_2.mp3"),
    (33, "于吉", "阵亡", "death", 0, 81232, "dead/charDead_2068.mp3"),
    (201, "关羽", "武神", "shen_wushen", 1, 113937, "shenguanyu02/shenguanyu_wushen_01.mp3"),
    (201, "关羽", "武神", "shen_wushen", 2, 86769, "shenguanyu02/shenguanyu_wushen_02.mp3"),
    (201, "关羽", "武魂", "shen_hun", 1, 121251, "shenguanyu02/shenguanyu_wuhun_01.mp3"),
    (201, "关羽", "武魂", "shen_hun", 2, 143194, "shenguanyu02/shenguanyu_wuhun_02.mp3"),
    (201, "关羽", "阵亡", "death", 0, 178720, "shenguanyu02/shenguanyu_dead.mp3"),
    (202, "吕蒙", "涉猎", "shen_shelie", 1, 25076, "1-spell/spell303_1.mp3"),
    (202, "吕蒙", "涉猎", "shen_shelie", 2, 53497, "1-spell/spell303_2.mp3"),
    (202, "吕蒙", "攻心", "shen_gongxin", 1, 44302, "1-spell/spell304_1.mp3"),
    (202, "吕蒙", "攻心", "shen_gongxin", 2, 30928, "1-spell/spell304_2.mp3"),
    (202, "吕蒙", "阵亡", "death", 0, 75649, "dead/charDead_202.mp3"),
    (203, "周瑜", "琴音", "shen_qinyin", 1, 121207, "1-spell/spell305_1.mp3"),
    (203, "周瑜", "琴音", "shen_qinyin", 2, 105324, "1-spell/spell305_2.mp3"),
    (203, "周瑜", "业炎", "shen_yeyan", 1, 82337, "1-spell/spell306_1.mp3"),
    (203, "周瑜", "业炎", "shen_yeyan", 2, 83590, "1-spell/spell306_2.mp3"),
    (203, "周瑜", "阵亡", "death", 0, 86934, "dead/charDead_203.mp3"),
    (204, "诸葛亮", "七星", "shen_qixing", 1, 74395, "zhugeliangshen02/ZhuGeLiangShen_QiXing_01.mp3"),
    (204, "诸葛亮", "七星", "shen_qixing", 2, 62274, "zhugeliangshen02/ZhuGeLiangShen_QiXing_02.mp3"),
    (204, "诸葛亮", "狂风", "shen_kuangfeng", 1, 55587, "zhugeliangshen02/ZhuGeLiangShen_KuangFeng_01.mp3"),
    (204, "诸葛亮", "狂风", "shen_kuangfeng", 2, 77321, "zhugeliangshen02/ZhuGeLiangShen_KuangFeng_02.mp3"),
    (204, "诸葛亮", "大雾", "shen_dawu", 1, 67290, "zhugeliangshen02/ZhuGeLiangShen_DaWu_01.mp3"),
    (204, "诸葛亮", "大雾", "shen_dawu", 2, 83172, "zhugeliangshen02/ZhuGeLiangShen_DaWu_02.mp3"),
    (204, "诸葛亮", "阵亡", "death", 0, 83172, "zhugeliangshen02/ZhuGeLiangShen_Dead.mp3"),
    (206, "吕布", "狂暴", "shen_kuangbao", 1, 41377, "shenlvbu01/ShenLvBu_KuangBao_01.mp3"),
    (206, "吕布", "狂暴", "shen_kuangbao", 2, 11283, "shenlvbu01/ShenLvBu_KuangBao_02.mp3"),
    (206, "吕布", "无谋", "shen_wumou", 1, 18389, "shenlvbu01/ShenLvBu_WuMou_01.mp3"),
    (206, "吕布", "无谋", "shen_wumou", 2, 32181, "shenlvbu01/ShenLvBu_WuMou_02.mp3"),
    (206, "吕布", "无前", "shen_wuqian", 1, 44720, "shenlvbu01/ShenLvBu_WuQian_01.mp3"),
    (206, "吕布", "无前", "shen_wuqian", 2, 33853, "shenlvbu01/ShenLvBu_WuQian_02.mp3"),
    (206, "吕布", "神愤", "shen_shenfen", 1, 55587, "shenlvbu01/ShenLvBu_ShenFen_01.mp3"),
    (206, "吕布", "神愤", "shen_shenfen", 2, 81501, "shenlvbu01/ShenLvBu_ShenFen_02.mp3"),
    (206, "吕布", "阵亡", "death", 0, 104906, "shenlvbu01/ShenLvBu_Dead.mp3"),
    (299, "刘备", "仁德", "j_rende", 1, 121251, "jieliubei01/JieLiuBei_JieRenDe_01.mp3"),
    (299, "刘备", "仁德", "j_rende", 2, 137969, "jieliubei01/JieLiuBei_JieRenDe_02.mp3"),
    (299, "刘备", "激将", "j_jijiang", 1, 114981, "jieliubei01/JieLiuBei_JiJiang_01.mp3"),
    (299, "刘备", "激将", "j_jijiang", 2, 123341, "jieliubei01/JieLiuBei_JiJiang_02.mp3"),
    (299, "刘备", "阵亡", "death", 0, 176630, "jieliubei01/JieLiuBei_Dead.mp3"),
]

# X5b（2026-11-30）：OL 官方 CDN 补录 31 周泰 / 205 神曹操 / 61 界黄忠。
# OL 的语音前缀与网页版不同，清单单独一份；下载到 sgs_web_voice/ol_<id>/ 下，
# 保持 CDN 相对路径。字节数由任务书给出，HEAD 逐个复核。
OL_BASE = "https://web.sanguosha.com/220/h5_2/res/runtime/pc/voice/spell/"
OL_CLIPS = [
    (31, "周泰", "不屈", "buqu", 1, 157823, "210zhoutai/1skill1_1.mp3"),
    (31, "周泰", "不屈", "buqu", 2, 154689, "210zhoutai/1skill1_2.mp3"),
    (31, "周泰", "奋激", "fenji", 1, 112893, "210zhoutai/1skill2_1.mp3"),
    (31, "周泰", "奋激", "fenji", 2, 140060, "210zhoutai/1skill2_2.mp3"),
    (31, "周泰", "阵亡", "death", 0, 198574, "210zhoutai/1dead01.mp3"),
    (205, "曹操", "归心", "shen_guixin", 1, 141105, "205shencaocao/1skill1_1.mp3"),
    (205, "曹操", "归心", "shen_guixin", 2, 193350, "205shencaocao/1skill1_2.mp3"),
    (205, "曹操", "阵亡", "death", 0, 233056, "205shencaocao/1dead01.mp3"),
    (61, "黄忠", "烈弓", "j_liegong", 1, 170362, "26jiehuangzhong/1skill1_1.mp3"),
    (61, "黄忠", "烈弓", "j_liegong", 2, 54378, "26jiehuangzhong/1skill1_2.mp3"),
    (61, "黄忠", "阵亡", "death", 0, 89905, "26jiehuangzhong/1dead01.mp3"),
]
OL_EXPECTED_TOTAL = 1646195
OL_LOG_JSON = os.path.join(ROOT, "out", "audio", "x5b_download_log.json")
OL_LOG_MD = os.path.join(ROOT, "out", "audio", "x5b_download_log.md")

# 本轮入库的 8 名武将（顺序即索引里的技能序）
TARGET_IDS = [32, 33, 201, 202, 203, 204, 206, 299]
OL_IDS = [31, 205, 61]
GENERAL_NAMES = {31: "周泰", 32: "张角", 33: "于吉", 61: "黄忠",
                 201: "关羽", 202: "吕蒙", 203: "周瑜", 204: "诸葛亮",
                 205: "曹操", 206: "吕布", 299: "刘备"}
# 变体（E(...)，有 baseGeneral）id，用于 stats 口径；299 本轮补上独立录音
VARIANT_IDS = [61, 108, 299] + list(range(300, 321)) + list(range(440, 447))

STATE = {"consecutive_fail": 0, "last_request": 0.0}


def log(msg):
    sys.stdout.write(str(msg) + "\n")
    sys.stdout.flush()


def ffmpeg_bin():
    return shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"


def ffprobe_bin():
    return shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe"


def md5_file(path):
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def probe_duration(path):
    cmd = [ffprobe_bin(), "-v", "error", "-show_entries", "format=duration",
           "-of", "default=nw=1:nk=1", path]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        raise RuntimeError("ffprobe 失败: %s"
                           % proc.stderr.decode("utf-8", "replace")[:160])
    text = proc.stdout.decode("utf-8", "replace").strip()
    if not text:
        raise RuntimeError("ffprobe 未读出时长")
    return float(text)


def audio_header_ok(path):
    with open(path, "rb") as fh:
        head = fh.read(4)
    return head[:3] == b"ID3" or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)


def clip_set(gid):
    """入库套号：默认 1；299 用 2 避开 1c176b6 已导出的同名 clip。"""
    return 2 if gid == 299 else 1


def skill_ordinals():
    order = {}
    for gid, _name, _cn, key, _seq, _size, _rel in CLIPS + OL_CLIPS:
        if key == "death":
            continue
        if (gid, key) not in order:
            order[(gid, key)] = 1 + len([1 for (g, _k) in order if g == gid])
    return order


SKILL_ORDINAL = skill_ordinals()


def target_name(entry):
    gid, _name, _cn, key, seq, _size, _rel = entry
    s = clip_set(gid)
    if key == "death":
        return "general_%03d_%ddead01.mp3" % (gid, s)
    return "general_%03d_%dskill%d_%d.mp3" % (gid, s, SKILL_ORDINAL[(gid, key)], seq)


def target_path(entry):
    return os.path.join(OUT_DIR, target_name(entry))


def pace():
    wait = MIN_INTERVAL - (time.monotonic() - STATE["last_request"])
    if wait > 0:
        time.sleep(wait)
    STATE["last_request"] = time.monotonic()


def http_once(url, method):
    req = urllib.request.Request(url, method=method,
                                 headers={"User-Agent": UA, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            status = getattr(resp, "status", 200)
            headers = {k.lower(): v for k, v in resp.headers.items()}
            body = resp.read() if method == "GET" else None
        return status, headers, body, None
    except urllib.error.HTTPError as exc:
        headers = {k.lower(): v for k, v in (exc.headers or {}).items()}
        return exc.code, headers, None, None
    except Exception as exc:  # 连接失败/超时/DNS 等
        return None, {}, None, exc


def fetch(url, method):
    """限速 + 重试（<=2 次、间隔 >=5s）+ 连续 3 次连接失败停 5 分钟。"""
    last_err = ""
    for attempt in range(RETRIES + 1):
        if attempt:
            log("      重试 %d/%d（等待 %.0fs）" % (attempt, RETRIES, RETRY_WAIT))
            time.sleep(RETRY_WAIT)
        pace()
        status, headers, body, err = http_once(url, method)
        if err is not None:
            last_err = str(err)
            STATE["consecutive_fail"] += 1
            log("      连接失败（连续 %d 次）：%s" % (STATE["consecutive_fail"], last_err))
            if STATE["consecutive_fail"] >= PAUSE_AFTER:
                log("      连续 %d 次连接失败，暂停 %d 秒" % (PAUSE_AFTER, PAUSE_SECONDS))
                time.sleep(PAUSE_SECONDS)
                STATE["consecutive_fail"] = 0
            continue
        STATE["consecutive_fail"] = 0
        if status is not None and 500 <= status < 600 and attempt < RETRIES:
            last_err = "HTTP %d" % status
            log("      HTTP %d，稍后重试" % status)
            continue
        return status, headers, body, None
    return None, {}, None, last_err


def head_check(entry, base=BASE):
    gid, name, cn, key, seq, size, rel = entry
    url = base + rel
    status, headers, _body, err = fetch(url, "HEAD")
    ctype = (headers.get("content-type") or "").split(";")[0].strip().lower()
    length = headers.get("content-length")
    rec = {
        "generalId": gid, "general": name, "skill": cn, "key": key, "seq": seq,
        "path": rel, "url": url, "method": "HEAD",
        "httpStatus": status, "contentType": headers.get("content-type"),
        "contentLength": int(length) if (length or "").isdigit() else None,
        "expectedBytes": size, "ok": False, "error": err,
    }
    if err:
        rec["error"] = "连接失败: " + err
        return rec
    problems = []
    if status != 200:
        problems.append("HTTP %s" % status)
    if ctype != "audio/mpeg":
        problems.append("Content-Type=%s" % (headers.get("content-type") or "空"))
    if rec["contentLength"] != size:
        problems.append("字节数 %s != 清单 %d" % (rec["contentLength"], size))
    rec["ok"] = not problems
    if problems:
        rec["error"] = "；".join(problems)
    return rec


def download(entry, head, base=BASE, stage_sub=""):
    gid, name, cn, key, seq, size, rel = entry
    url = base + rel
    dest = os.path.join(STAGE, stage_sub, rel)
    rec = dict(head)
    rec.pop("error", None)
    rec.update({"stagedPath": dest, "status": "pending", "bytes": None,
                "md5": None, "duration": None, "header": None, "transcode": None})
    if not head.get("ok"):
        rec["status"] = "skipped_head_mismatch"
        log("    跳过：HEAD 复核未通过（%s）" % head.get("error"))
        return rec
    if os.path.exists(dest) and os.path.getsize(dest) == size:
        log("    已存在且大小一致，复用：%s" % rel)
        rec["status"] = "reused"
    else:
        status, headers, body, err = fetch(url, "GET")
        if err:
            rec["status"] = "failed_connection"
            rec["error"] = err
            log("    下载失败：%s" % err)
            return rec
        ctype = (headers.get("content-type") or "").split(";")[0].strip().lower()
        if status != 200 or ctype != "audio/mpeg":
            rec["status"] = "failed_http"
            rec["error"] = "GET HTTP %s / %s" % (status, headers.get("content-type"))
            log("    下载失败：%s" % rec["error"])
            return rec
        if len(body) != size:
            rec["status"] = "failed_size"
            rec["error"] = "GET 字节 %d != 清单 %d（不覆盖已有文件）" % (len(body), size)
            log("    下载失败：%s" % rec["error"])
            return rec
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        tmp = dest + ".part"
        with open(tmp, "wb") as fh:
            fh.write(body)
        os.replace(tmp, dest)
        rec["status"] = "downloaded"
    raw = open(dest, "rb").read()
    rec["bytes"] = len(raw)
    rec["md5"] = hashlib.md5(raw).hexdigest()
    rec["header"] = "ID3" if raw[:3] == b"ID3" else "0xFFE"
    if not audio_header_ok(dest):
        rec["status"] = "failed_header"
        rec["error"] = "文件头不是 ID3/0xFFE"
        return rec
    try:
        rec["duration"] = round(probe_duration(dest), 3)
    except Exception as exc:
        rec["status"] = "failed_probe"
        rec["error"] = str(exc)
        return rec
    if rec["duration"] <= 0.3:
        rec["status"] = "failed_duration"
        rec["error"] = "时长 %.3fs <= 0.3s" % rec["duration"]
        return rec
    if rec["status"] == "pending":
        rec["status"] = "ok"
    log("    OK %s  %d B  %s  %.3fs" % (rel, rec["bytes"], rec["md5"], rec["duration"]))
    return rec


def transcode(entry, rec, src):
    gid, name, cn, key, seq, size, rel = entry
    out_name = target_name(entry)
    out_path = os.path.join(OUT_DIR, out_name)
    t = {"file": "general/" + out_name, "status": "pending", "bytes": None,
         "md5": None, "duration": None}
    rec["transcode"] = t
    if not os.path.exists(src):
        t["status"] = "missing_source"
        return rec
    if os.path.exists(out_path):
        t["status"] = "skipped_exists"
        t["bytes"] = os.path.getsize(out_path)
        t["md5"] = md5_file(out_path)
        try:
            t["duration"] = round(probe_duration(out_path), 3)
        except Exception:
            t["duration"] = None
        log("    转码跳过（已存在）：%s" % out_name)
        return rec
    os.makedirs(OUT_DIR, exist_ok=True)
    cmd = [ffmpeg_bin(), "-v", "error", "-y", "-i", src,
           "-codec:a", "libmp3lame", "-b:a", "48k",
           "-ar", "22050", "-ac", "1", out_path]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        t["status"] = "failed_ffmpeg"
        t["error"] = proc.stderr.decode("utf-8", "replace")[:160]
        if os.path.exists(out_path):
            os.remove(out_path)
        return rec
    t["bytes"] = os.path.getsize(out_path)
    t["md5"] = md5_file(out_path)
    try:
        t["duration"] = round(probe_duration(out_path), 3)
    except Exception as exc:
        t["status"] = "failed_probe"
        t["error"] = str(exc)
        return rec
    if not t["duration"] or t["duration"] <= 0.3:
        t["status"] = "failed_duration"
        return rec
    t["status"] = "ok"
    log("    转码 %s  %d B  %.3fs" % (out_name, t["bytes"], t["duration"]))
    return rec


def write_log(records, heads, log_json=LOG_JSON, log_md=LOG_MD,
              title="X5 缺失语音下载日志（官方网页版 CDN）", source=BASE,
              checklist="sgs-缺失语音下载清单.md（46 个 mp3，3,712,209 B）",
              expected=EXPECTED_TOTAL):
    os.makedirs(os.path.dirname(log_json), exist_ok=True)
    ok = [r for r in records if r.get("status") in ("ok", "reused", "downloaded")]
    skipped = [r for r in records if r.get("status", "").startswith("skipped")]
    failed = [r for r in records if r.get("status", "").startswith("failed")]
    total_bytes = sum(r.get("bytes") or 0 for r in ok)
    payload = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "source": source,
        "checklist": checklist,
        "downloaded": "2026-11-30",
        "requestPolicy": {"userAgent": UA, "minIntervalSeconds": MIN_INTERVAL,
                          "maxRetries": RETRIES, "retryWaitSeconds": RETRY_WAIT,
                          "pauseAfterConsecutiveConnFailures": PAUSE_AFTER,
                          "pauseSeconds": PAUSE_SECONDS},
        "summary": {"clips": len(records), "ok": len(ok), "skipped": len(skipped),
                    "failed": len(failed), "bytes": total_bytes,
                    "expectedBytes": expected,
                    "transcoded": len([r for r in records
                                       if (r.get("transcode") or {}).get("status") == "ok"])},
        "items": records,
        "headOnly": heads,
    }
    with open(log_json, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    lines = ["# " + title, ""]
    lines.append("> 由 `tools/x5_download_voices.py` 生成。原始文件不入库，"
                 "只转码后的 `assets/audio/general/*.mp3` 入库。")
    lines.append("")
    lines.append("- 下载日期：2026-11-30")
    lines.append("- 来源：`%s`" % source)
    lines.append("- 限速：每 %.0f 秒最多 1 个请求；失败最多重试 %d 次、间隔 ≥%.0f 秒；"
                 "连续 %d 次连接失败停 %d 秒" % (MIN_INTERVAL, RETRIES, RETRY_WAIT,
                                             PAUSE_AFTER, PAUSE_SECONDS))
    lines.append("- 合计：%d 个文件 / %d B（清单预期 %d B）"
                 % (len(ok), total_bytes, expected))
    lines.append("")
    lines.append("| 武将 | 技能 | HEAD | 字节 | MD5 | 时长 s | 入库文件 | 转码 |")
    lines.append("|---|---|---|---:|---|---:|---|---|")
    for r in records:
        t = r.get("transcode") or {}
        lines.append("| %s %s | %s | %s | %s | `%s` | %s | `%s` | %s |"
                     % (r["generalId"], r["general"], r["skill"],
                        r.get("httpStatus"), r.get("bytes") or "-",
                        r.get("md5") or "-", r.get("duration") or "-",
                        t.get("file") or "-", t.get("status") or "-"))
    lines.append("")
    if skipped or failed:
        lines.append("## 跳过 / 失败")
        lines.append("")
        for r in skipped + failed:
            lines.append("- %s %s %s：%s %s"
                         % (r["generalId"], r["general"], r["skill"],
                            r.get("status"), r.get("error") or ""))
        lines.append("")
    with open(log_md, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def index_update():
    idx = json.load(open(INDEX, encoding="utf-8"))
    grouped = {}
    skill_order = {}
    for entry in CLIPS + OL_CLIPS:
        gid, _name, _cn, key, _seq, _size, _rel = entry
        grouped.setdefault(gid, {}).setdefault(key, []).append("general/" + target_name(entry))
        if key != "death":
            skill_order.setdefault(gid, [])
            if key not in skill_order[gid]:
                skill_order[gid].append(key)
    for gid in TARGET_IDS + OL_IDS:
        node = grouped[gid]
        skill_map = {}
        for key in skill_order.get(gid, []):
            skill_map[key] = node[key]
        if "death" in node:
            skill_map["death"] = node["death"]
        idx.setdefault("generalSkills", {})[str(gid)] = skill_map
        skills = []
        for key in skill_order.get(gid, []):
            skills.extend(node[key])
        idx.setdefault("generals", {})[str(gid)] = {
            "name": GENERAL_NAMES[gid],
            "skill": skills,
            "death": list(node.get("death") or []),
        }
    missing = [g for g in idx.get("missingGenerals", []) if g not in (31, 32, 33)]
    idx["missingGenerals"] = missing

    stats = idx.setdefault("stats", {})
    variants = []
    skill_clips = 0
    for vid in VARIANT_IDS:
        node = idx.get("generalSkills", {}).get(str(vid)) or {}
        files = []
        for key, items in node.items():
            if key != "death" and items:
                files.extend(items)
        if files:
            variants.append(vid)
            skill_clips += len(files)
    stats["variantGenerals"] = len(variants)
    stats["variantSkillClips"] = skill_clips
    idx["generated"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")

    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(idx, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    with open(INDEX_JS, "w", encoding="utf-8") as fh:
        fh.write("/* Auto-generated from audio_index.json for file:// / APK */\n")
        fh.write("globalThis.SGS_AUDIO_INDEX = ")
        json.dump(idx, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")
    log("索引已更新：新增/覆盖 %d 名武将；missingGenerals=%s；"
        "变体 %d 名 / 技能 clip %d" % (len(TARGET_IDS + OL_IDS), missing,
                                    stats["variantGenerals"], stats["variantSkillClips"]))
    return 0


def index_verify():
    """校验索引里 X5/X5b 条目的文件：文件存在、非空、时长 > 0.3s。"""
    idx = json.load(open(INDEX, encoding="utf-8"))
    problems, count = [], 0
    for gid in TARGET_IDS + OL_IDS:
        node = idx["generalSkills"].get(str(gid)) or {}
        if not node:
            problems.append("%d 缺 generalSkills" % gid)
        for key, files in node.items():
            if not files:
                problems.append("%d/%s 数组为空" % (gid, key))
            for rel in files:
                count += 1
                path = os.path.join(ROOT, "assets", "audio", rel)
                if not os.path.exists(path):
                    problems.append("%s 不存在" % rel)
                    continue
                size = os.path.getsize(path)
                if size <= 0:
                    problems.append("%s 为空" % rel)
                    continue
                if not audio_header_ok(path):
                    problems.append("%s 文件头异常" % rel)
                try:
                    dur = probe_duration(path)
                except Exception as exc:
                    problems.append("%s ffprobe 失败：%s" % (rel, exc))
                    continue
                if dur <= 0.3:
                    problems.append("%s 时长 %.3fs <= 0.3s" % (rel, dur))
        gen = idx["generals"].get(str(gid)) or {}
        if not gen.get("skill"):
            problems.append("%d generals.skill 为空" % gid)
        if not gen.get("death"):
            problems.append("%d generals.death 为空" % gid)
    log("索引校验：%d 个文件，问题 %d 条" % (count, len(problems)))
    for p in problems[:40]:
        log("  FAIL " + p)
    return 1 if problems else 0


def run_ol(args):
    """X5b：OL 官方 CDN 补录 31 / 205 / 61。"""
    total = sum(c[5] for c in OL_CLIPS)
    if total != OL_EXPECTED_TOTAL:
        sys.exit("OL 清单字节合计 %d != %d" % (total, OL_EXPECTED_TOTAL))
    if not os.path.isdir(STAGE):
        os.makedirs(STAGE, exist_ok=True)
        log("已新建下载目录：%s" % STAGE)
    def sub(gid):
        return "ol_%03d" % gid

    heads = []
    records = []
    if not args.transcode_only:
        log("== X5b OL CDN HEAD 复核 %d 个地址（限速 1 req/s）==" % len(OL_CLIPS))
        for i, entry in enumerate(OL_CLIPS, 1):
            rec = head_check(entry, OL_BASE)
            heads.append(rec)
            log("[%02d/%02d] %s %s %s  HTTP %s  %s B  %s"
                % (i, len(OL_CLIPS), rec["generalId"], rec["general"], rec["skill"],
                   rec["httpStatus"], rec["contentLength"],
                   "OK" if rec["ok"] else rec.get("error")))
        total_bytes = sum(h.get("contentLength") or 0 for h in heads if h.get("ok"))
        log("HEAD 通过 %d/%d，字节合计 %d（清单 %d）"
            % (len([h for h in heads if h.get("ok")]), len(heads),
               total_bytes, OL_EXPECTED_TOTAL))
        denied = [h for h in heads if not h.get("ok")]
        for h in denied:
            log("  未通过：%s  %s" % (h["path"], h.get("error")))
        if args.head_only:
            write_log([], heads, OL_LOG_JSON, OL_LOG_MD,
                      "X5b OL 官方 CDN 补录下载日志（31 / 205 / 61）", OL_BASE,
                      "task-42（OL CDN，11 个 mp3，1,646,195 B）", OL_EXPECTED_TOTAL)
            return 0 if not denied else 1

    if not args.transcode_only:
        log("== X5b 下载并校验 ==")
        for i, (entry, head) in enumerate(zip(OL_CLIPS, heads), 1):
            log("[%02d/%02d] %s %s %s" % (i, len(OL_CLIPS), entry[0], entry[1], entry[2]))
            records.append(download(entry, head, OL_BASE, sub(entry[0])))
    else:
        for entry in OL_CLIPS:
            records.append({"generalId": entry[0], "general": entry[1], "skill": entry[2],
                            "key": entry[3], "seq": entry[4], "path": entry[6],
                            "url": OL_BASE + entry[6], "httpStatus": None,
                            "contentLength": None, "expectedBytes": entry[5], "ok": True})

    bad = [r for r in records if not r.get("ok", True)
           or r.get("status", "").startswith("failed")
           or r.get("status") == "skipped_head_mismatch"]
    if bad:
        log("X5b 下载阶段有 %d 条未通过，仍继续转码已下载文件" % len(bad))

    log("== X5b 转码入库（48 kbps / 22050 Hz / 单声道，不覆盖已有文件）==")
    for entry, rec in zip(OL_CLIPS, records):
        src = os.path.join(STAGE, sub(entry[0]), entry[6])
        if os.path.exists(src):
            transcode(entry, rec, src)
    write_log(records, [], OL_LOG_JSON, OL_LOG_MD,
              "X5b OL 官方 CDN 补录下载日志（31 / 205 / 61）", OL_BASE,
              "task-42（OL CDN，11 个 mp3，1,646,195 B）", OL_EXPECTED_TOTAL)

    ok = [r for r in records if (r.get("transcode") or {}).get("status") in ("ok", "skipped_exists")]
    log("X5b 转码完成/已存在：%d/%d" % (len(ok), len(OL_CLIPS)))
    return 0 if len(ok) == len(OL_CLIPS) else 1


def main():
    ap = argparse.ArgumentParser(description="X5 缺失武将语音下载/校验/转码")
    ap.add_argument("--head-only", action="store_true", help="只做 HEAD 复核")
    ap.add_argument("--transcode-only", action="store_true", help="只转码已下载文件")
    ap.add_argument("--index", action="store_true", help="更新 audio_index.json/.js")
    ap.add_argument("--verify", action="store_true", help="只校验索引条目")
    ap.add_argument("--ol", action="store_true", help="X5b：OL CDN 补录 31/205/61")
    ap.add_argument("--force", action="store_true", help="忽略已有暂存文件重新下载")
    args = ap.parse_args()

    if sum(bool(c) for c in (args.head_only, args.transcode_only, args.index, args.verify)) > 1:
        sys.exit("--head-only / --transcode-only / --index / --verify 只能选一个")

    total = sum(c[5] for c in CLIPS)
    if total != EXPECTED_TOTAL:
        sys.exit("清单字节合计 %d != %d" % (total, EXPECTED_TOTAL))

    if args.verify:
        return index_verify()
    if args.index:
        return index_update()
    if args.ol:
        return run_ol(args)

    if not (args.head_only or args.transcode_only):
        if os.path.isdir(STAGE):
            existing = [f for f in os.listdir(STAGE) if f != ".DS_Store"]
            if existing:
                log("下载目录已存在且非空（%d 项），按断点续传处理：%s"
                    % (len(existing), STAGE))
            else:
                log("下载目录已存在但为空：%s" % STAGE)
        else:
            os.makedirs(STAGE, exist_ok=True)
            log("已新建下载目录：%s" % STAGE)

    heads = []
    records = []
    if not args.transcode_only:
        log("== HEAD 复核 %d 个地址（限速 1 req/s）==" % len(CLIPS))
        for i, entry in enumerate(CLIPS, 1):
            rec = head_check(entry)
            heads.append(rec)
            log("[%02d/%02d] %s %s %s  HTTP %s  %s B  %s"
                % (i, len(CLIPS), rec["generalId"], rec["general"], rec["skill"],
                   rec["httpStatus"], rec["contentLength"],
                   "OK" if rec["ok"] else rec.get("error")))
            if args.head_only:
                records.append(rec)
        total_bytes = sum(h.get("contentLength") or 0 for h in heads if h.get("ok"))
        log("HEAD 通过 %d/%d，字节合计 %d（清单 %d）"
            % (len([h for h in heads if h.get("ok")]), len(heads),
               total_bytes, EXPECTED_TOTAL))
        denied = [h for h in heads if not h.get("ok")]
        for h in denied:
            log("  未通过：%s  %s" % (h["path"], h.get("error")))
        if args.head_only:
            write_log([], heads)
            return 0 if not denied else 1

    if not args.transcode_only:
        log("== 下载并校验 ==")
        for i, (entry, head) in enumerate(zip(CLIPS, heads), 1):
            log("[%02d/%02d] %s %s %s" % (i, len(CLIPS), entry[0], entry[1], entry[2]))
            records.append(download(entry, head))
    else:
        for entry in CLIPS:
            base = {"generalId": entry[0], "general": entry[1], "skill": entry[2],
                    "key": entry[3], "seq": entry[4], "path": entry[6],
                    "url": BASE + entry[6], "httpStatus": None,
                    "contentLength": None, "expectedBytes": entry[5], "ok": True}
            records.append(base)

    bad = [r for r in records if not r.get("ok", True) or r.get("status", "").startswith("failed")
           or r.get("status") == "skipped_head_mismatch"]
    if bad:
        log("下载阶段有 %d 条未通过，仍继续转码已下载文件" % len(bad))

    log("== 转码入库（48 kbps / 22050 Hz / 单声道，不覆盖已有文件）==")
    for entry, rec in zip(CLIPS, records):
        if os.path.exists(os.path.join(STAGE, entry[6])):
            transcode(entry, rec, os.path.join(STAGE, entry[6]))
    write_log(records, [])

    ok = [r for r in records if (r.get("transcode") or {}).get("status") in ("ok", "skipped_exists")]
    log("转码完成/已存在：%d/%d" % (len(ok), len(CLIPS)))
    return 0 if len(ok) == len(CLIPS) else 1


if __name__ == "__main__":
    sys.exit(main())
