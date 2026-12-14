# -*- coding: utf-8 -*-
# zz_verify.rpy -- 覆盖率 + 截图回归（只在本机副本里用，不进交付包）
# 跑法：
#   python <copy>\lib\py3-windows-x86_64\python.exe <copy>\Persona4RiseGaiden.py <copy> test zz_verify --savedir <tmp>
# 输出：<copy>\zz_verify.log（纯计数，不含译文）+ 截图

init 500 python:

    def zz_report(tag, value=None):
        import io, os
        path = os.path.join(renpy.config.basedir, "zz_verify.log")
        with io.open(path, "a", encoding="utf-8") as fh:
            fh.write(u"%s=%r\n" % (tag, value))

    def zz_coverage():
        t = renpy.game.script.translator
        total = set(t.default_translates)
        ours = set(k[0] for k, v in t.language_translates.items()
                   if k[1] == "chinese"
                   and str(getattr(v, "filename", "")).replace("\\", "/").split("/")[-1].startswith("zz_zh_"))
        covered = ours & total
        uncovered = sorted(total - covered)
        nonempty = [i for i in uncovered
                    if str(getattr(t.default_translates[i], "what", "") or "").strip() not in ("", "...", "..")]
        zz_report("patch_nodes", len(ours))
        zz_report("total_blocks", len(total))
        zz_report("covered", len(covered))
        zz_report("uncovered_all", len(uncovered))
        zz_report("uncovered_nonempty", len(nonempty))
        zz_report("strings_chinese", len(renpy.game.script.translator.strings["chinese"].translations))
        zz_report("config_language", config.language)
        zz_report("font_map_entries", len(config.font_replacement_map))
        zz_report("ui_hook", bool(getattr(renpy.text.text.Text, "_zz_patched", False)))
        zz_report("sample_dialogue_translated",
                  renpy.game.script.translator.lookup_translate("prologue_17ebb81a") is not None)
        zz_report("sample_string_translated",
                  renpy.translate_string(" Pay 20,000 Yen") != " Pay 20,000 Yen")
        try:
            from renpy.text.text import Text as _T
            zz_report("sample_ui_hook_translated", _T("Inventory").text != "Inventory")
        except Exception as e:
            zz_report("sample_ui_hook_error", str(e)[:120])

init 500 python:
    config.label_overrides["splashscreen"] = "zz_verify_noop"
    config.has_autosave = False

label zz_verify_noop:
    return

testcase zz_verify:
    $ renpy.persistent.should_save_persistent = False
    $ zz_coverage()
    $ renpy.screenshot(renpy.config.basedir + "/zz_v_menu.png")
    run Start()
    pause 4.0
    $ zz_report("pref_language_ingame", renpy.game.preferences.language)
    $ renpy.screenshot(renpy.config.basedir + "/zz_v_story.png")
    $ renpy.quit()

# 输入玩家姓名后继续推进，抓真实对白框（名字标签 + 字体 + 标点）
testcase zz_verify_story:
    $ renpy.persistent.should_save_persistent = False
    run Start()
    pause 3.0
    click pos (960, 540)
    pause 1.0
    click pos (960, 540)
    pause 1.0
    click pos (960, 540)
    pause 1.5
    type "Yu"
    pause 0.8
    type RETURN
    pause 1.2
    type "Narukami"
    pause 0.8
    type RETURN
    pause 1.5
    click pos (960, 540)
    pause 1.2
    click pos (960, 540)
    pause 1.2
    click pos (960, 540)
    pause 1.5
    click pos (960, 540)
    pause 1.5
    click pos (960, 540)
    pause 1.5
    click pos (960, 540)
    pause 1.5
    click pos (960, 540)
    pause 1.5
    click pos (960, 540)
    pause 2.0
    $ renpy.screenshot(renpy.config.basedir + "/zz_v_dialog.png")
    $ zz_report("dialog_screen", renpy.get_screen("say") is not None)
    $ renpy.quit()

# 直接跳到一个菜单块，验证「菜单选项走字符串表」在真游戏里生效
testcase zz_verify_choice:
    $ renpy.persistent.should_save_persistent = False
    run Start()
    pause 3.0
    $ renpy.jump("menu01")
    pause 3.0
    $ renpy.screenshot(renpy.config.basedir + "/zz_v_choice.png")
    $ zz_report("choice_screen", renpy.get_screen("choice") is not None)
    $ renpy.quit()
