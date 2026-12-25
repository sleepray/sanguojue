#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""让每名武将只用官方默认的一套录音，并去掉不属于该技能的录音。

不同皮肤由不同演员配音；以前技能随机播两套、阵亡随机播五套以上，听起来像换了人。
规则：
  1. 只认官方配置（list2.sgs 的 heromusic）里「同一武将 + 同名技能」的录音；
     官方 CDN 补录的武将（CDN_ONLY）本来就不在配置里，保留原条目。
  2. 逐条照官方标为默认的条目取（配置里 b == "-1"）；一条默认都没有时，才取覆盖技能最多的一套。
     1～25 号的默认录音文件名多是 2skill…，1skill… 标的是 -2；不能按文件名里的数字挑。
     陆逊、SP 赵云的默认录音跨两个文件号，是官方配置如此。
  3. 默认里缺某个技能时保持安静，不拿别的皮肤或别的技能顶替。

用法：python3 tools/pick_voice_skin.py [--check]   # --check 只核对，不写文件；需要原版包（SGS_SRC）
"""
import json
import os
import re
import sys

import build_general_skill_map as base

INDEX = os.path.join(base.ROOT, "assets", "audio_index.json")
INDEX_JS = os.path.join(base.ROOT, "assets", "audio_index.js")
CDN_ONLY = {31, 32, 33, 201, 202, 203, 204, 205, 206}
# 原文件是 100 多秒的静音占位，不能用
SILENT = {"general_004_1dead01.mp3", "general_006_1dead01.mp3"}


def pick(gid, skills, entries, local):
    """返回 (皮肤号, {技能 key 或 death: [文件]})"""
    skins, default, nums = {}, {}, set()
    for e in entries:
        for fld in ("f", "g"):
            path = e.get(fld)
            m = re.match(r"^(\d+)[^/]*/((\d+)(?:skill|dead)\w+)$", path or "")
            if not m or int(m.group(1)) != gid:
                continue
            fn = "general_%03d_%s.mp3" % (gid, m.group(2))
            if fn not in local or fn in SILENT:
                continue
            keys = ["death"] if e.get("e") else [s["key"] for s in skills if s["cn"] == e.get("d")]
            groups = [skins.setdefault(int(m.group(3)), {})] if keys else []
            if keys and str(e.get("b")) == "-1":
                groups.append(default)
                nums.add(m.group(3))
            for k in keys:
                for grp in groups:
                    lst = grp.setdefault(k, [])
                    if "general/" + fn not in lst:
                        lst.append("general/" + fn)
    if not skins:
        return None, {}
    if default:
        return "、".join(sorted(nums)), {k: sorted(v) for k, v in default.items()}
    best = min(skins, key=lambda s: (-len(skins[s]), s))
    return best, {k: sorted(v) for k, v in skins[best].items()}


def main():
    hero = {}
    for ids, rows in base.load_heromusic().items():
        for one in ids.split(","):      # 官方有「299,4081」这种合写
            hero.setdefault(one, []).extend(rows)
    local = set(os.listdir(base.GENERAL_DIR))
    with open(INDEX, encoding="utf-8") as fh:
        idx = json.load(fh)
    before = json.dumps(idx, ensure_ascii=False, sort_keys=True)
    for g in base.load_generals():
        gid = g["id"]
        if gid in CDN_ONLY:
            continue
        skin, voices = pick(gid, g["skills"], hero.get(str(gid), []), local)
        if not voices:
            continue
        old = idx["generalSkills"].get(str(gid), {})
        gone = [s["cn"] for s in g["skills"] if old.get(s["key"]) and not voices.get(s["key"])]
        new = [s["cn"] for s in g["skills"] if not old.get(s["key"]) and voices.get(s["key"])]
        if str(skin) != "1" or gone or new:
            base.log("%s %s：第 %s 套%s%s" % (gid, g["name"], skin,
                     "；不再播 " + "、".join(gone) if gone else "", "；补上 " + "、".join(new) if new else ""))
        idx["generalSkills"][str(gid)] = voices
        node = idx["generals"].setdefault(str(gid), {"name": g["name"]})
        node["skill"] = sorted({f for k, v in voices.items() if k != "death" for f in v})
        node["death"] = voices.get("death", [])
    changed = json.dumps(idx, ensure_ascii=False, sort_keys=True) != before
    if "--check" in sys.argv:
        sys.exit("索引与官方配置不一致，请运行 tools/pick_voice_skin.py" if changed else 0)
    if changed:
        with open(INDEX, "w", encoding="utf-8") as fh:
            json.dump(idx, fh, ensure_ascii=False, indent=2)
        with open(INDEX_JS, encoding="utf-8") as fh:
            head = fh.read().split("{", 1)[0]
        with open(INDEX_JS, "w", encoding="utf-8") as fh:
            fh.write(head + json.dumps(idx, ensure_ascii=False, separators=(",", ":")) + ";\n")
    base.log("已更新" if changed else "无变化")


if __name__ == "__main__":
    main()
