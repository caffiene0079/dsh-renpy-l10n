# ============================================================================
#  zz_probe.rpy —— renpy test 运行器用的探针模板
#  放 game/ 下，跑一次后删除（连同同名 .rpyc）
#
#  用法（发行版用包内 console python）：
#    <game>\lib\py3-windows-x86_64\python.exe <game>\<entry>.py <game> test zz_probe --savedir <tmp>
# ============================================================================

init python:

    _ZZ_LOG = None          # 由启动参数或下面写死；留空则写到游戏目录
    _ZZ_LANG = "Chinese"    # 目标语言名，与 translate <lang> 一致
    _ZZ_PATCH_FILES = ("zz_zh_full.rpy", "zz_zh_gap.rpy")

    def zz_log(tag, value=None):
        import io, os
        path = _ZZ_LOG or os.path.join(renpy.config.basedir, "zz_probe.log")
        with io.open(path, "a", encoding="utf-8") as fh:
            fh.write("%s=%r\n" % (tag, value))

    def zz_coverage():
        """本补丁提供的节点数 / 覆盖率 / 仍未覆盖且非空的块数。"""
        import io, os, traceback
        try:
            t = renpy.game.script.translator
            lt = t.language_translates
            ours = set(k[0] for k, v in lt.items()
                       if k[1] == _ZZ_LANG
                       and any(str(getattr(v, "filename", "")).endswith(f) for f in _ZZ_PATCH_FILES))
            total = set(t.default_translates)
            covered = ours & total
            uncovered = sorted(total - covered)
            nonempty = [i for i in uncovered
                        if str(getattr(t.default_translates[i], "what", "") or "").strip() not in ("", "...")]
            path = _ZZ_LOG or os.path.join(renpy.config.basedir, "zz_probe.log")
            with io.open(path, "a", encoding="utf-8") as fh:
                fh.write("patch_nodes=%d\n" % len(ours))
                fh.write("total_blocks=%d\n" % len(total))
                fh.write("covered=%d (%.2f%%)\n" % (len(covered), 100.0 * len(covered) / max(1, len(total))))
                fh.write("uncovered=%d  nonempty=%d\n" % (len(uncovered), len(nonempty)))
                for i in nonempty[:20]:
                    fh.write("  leftover\t%s\t%r\n" % (i, str(getattr(t.default_translates[i], "what", ""))[:80]))
        except Exception:
            import io, os
            path = _ZZ_LOG or os.path.join(renpy.config.basedir, "zz_probe.log")
            io.open(path, "a", encoding="utf-8").write(traceback.format_exc())

    def zz_dump_gap(path):
        """把「未覆盖」的块导出成可翻译的 TSV（idx/identifier/who/with/old_zh/english/prev/next）。"""
        import io
        t = renpy.game.script.translator
        lt = t.language_translates
        ours = set(k[0] for k, v in lt.items()
                   if k[1] == _ZZ_LANG
                   and any(str(getattr(v, "filename", "")).endswith(f) for f in _ZZ_PATCH_FILES))
        uncovered = [i for i in t.default_translates if i not in ours]
        with io.open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write("idx\tidentifier\twho\twith\told_zh\tenglish\tprev\tnext\n")
            prev = ""
            for n, i in enumerate(uncovered):
                node = t.default_translates[i]
                old = lt.get((i, _ZZ_LANG))
                old_text = str(getattr(old, "what", "") or "") if old is not None else ""
                fh.write("\t".join([
                    str(n), i, str(getattr(node, "who", "") or ""), str(getattr(node, "with_", "") or ""),
                    old_text.replace("\t", " ").replace("\n", "\\n"),
                    str(getattr(node, "what", "") or "").replace("\t", " ").replace("\n", "\\n"),
                    prev, ""]) + "\n")
                prev = str(getattr(node, "what", "") or "").replace("\t", " ").replace("\n", "\\n")

    # 没有真实 splashscreen 时，语言初始化不会被触发，测试里跳过它
    config.label_overrides["splashscreen"] = "zz_probe_noop"
    config.has_autosave = False


label zz_probe_noop:
    return


testcase zz_probe:
    description "coverage + screenshot"

    $ renpy.persistent.should_save_persistent = False
    $ renpy.change_language(_ZZ_LANG)
    run Start()
    pause 2.5

    $ zz_coverage()
    $ zz_log("language", renpy.game.preferences.language)
    $ zz_log("config_language", config.language)
    $ renpy.screenshot(renpy.config.basedir + "/zz_probe.png")

    # 需要补漏清单时打开下面两行
    # $ zz_dump_gap(renpy.config.basedir + "/zz_gap.tsv")
    # $ zz_log("gap_dumped", True)

    $ renpy.persistent.should_save_persistent = False
    exit
