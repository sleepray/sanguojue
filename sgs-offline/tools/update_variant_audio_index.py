#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把变体武将（E(...)）的技能级语音合并进 assets/audio_index.json / .js。

前置：
  python3 tools/build_general_audio.py       # 导出 general_<id>_<clip>.mp3
  python3 tools/build_general_skill_map.py   # 生成 out/general_audio_map.json

本脚本只增加 58 号以后的变体/扩展武将，不动 1~57 的原版条目；
没有成功映射到任何技能文件的变体跳过（例如 299 当前 list2 无条目）。
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
INDEX = os.path.join(ROOT, "assets", "audio_index.json")
INDEX_JS = os.path.join(ROOT, "assets", "audio_index.js")
MAP = os.path.join(ROOT, "out", "general_audio_map.json")


def log(msg):
    print(msg, flush=True)


def load_names():
    sys.path.insert(0, HERE)
    import build_general_skill_map as b
    return {g["id"]: g["name"] for g in b.load_generals()}


def main():
    if not os.path.exists(MAP):
        sys.exit("缺少 %s，请先跑 tools/build_general_skill_map.py" % MAP)
    idx = json.load(open(INDEX, encoding="utf-8"))
    mapping = json.load(open(MAP, encoding="utf-8"))
    names = load_names()
    added, skipped = [], []
    for gid_s, node in mapping.items():
        gid = int(gid_s)
        if gid <= 57:
            continue
        skills = []
        for key, files in node.items():
            if key == "death":
                continue
            if files:
                skills.extend(files)
        death = list(node.get("death") or [])
        if not skills and not death:
            skipped.append(gid)
            continue
        skill_map = {}
        for key, files in node.items():
            if key != "death" and files:
                skill_map[key] = list(files)
        if death:
            skill_map["death"] = death
        idx.setdefault("generalSkills", {})[gid_s] = skill_map
        idx.setdefault("generals", {})[gid_s] = {
            "name": names.get(gid, str(gid)),
            "skill": sorted(set(skills)),
            "death": death,
        }
        added.append((gid, len(skills), len(death), len(skill_map)))
    idx["generated"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    idx.setdefault("stats", {})["variantGenerals"] = len(added)
    idx["stats"]["variantSkillClips"] = sum(a[1] for a in added)
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(idx, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    with open(INDEX_JS, "w", encoding="utf-8") as fh:
        fh.write("/* Auto-generated from audio_index.json for file:// / APK */\n")
        fh.write("globalThis.SGS_AUDIO_INDEX = ")
        json.dump(idx, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")
    log("已合并 %d 名变体；跳过无技能/阵亡素材 %d 名" % (len(added), len(skipped)))
    for gid, s, d, n in added:
        log("  %4d %-6s 技能 %3d 阵亡 %d keys=%d" % (gid, names.get(gid, ""), s, d, n))
    log("索引：generalSkills=%d generals=%d" % (len(idx["generalSkills"]), len(idx["generals"])))


if __name__ == "__main__":
    main()
