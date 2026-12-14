# ============================================================================
#  zz_lang_font.rpy —— 默认语言 + 全局字体替换模板
#
#  解决两件事：
#   1) 启动就进目标语言，不用去设置里手动切
#      （00start.rpy 在 init -1600 把 config.language 置 None；init 1 晚于它、
#       又晚于游戏自己在 init 0 的 define，且不触发 lint 的 init 优先级告警）
#   2) 切语言后不再满屏方块：gui.text_font 是 define，只在 init 求值一次，
#      运行期切语言不会重算；这里改用 config.font_replacement_map（每取字形都查）
#
#  放 game/ 下，字体放 game/fonts/ 。卸载 = 删本文件与同名 .rpyc。
# ============================================================================

init 1 python:
    config.language = "Chinese"          # 改成目标语言名，与 translate <lang> 一致


init 900 python:

    ZZ_FONT = "fonts/zz_cjk_full.otf"    # 换成实际放进去的全量 CJK 字体

    if not renpy.loadable(ZZ_FONT):
        ZZ_FONT = None                    # 没放字体就跳过，避免整屏报错

    if ZZ_FONT:
        _zz_targets = [i for i in renpy.list_files()
                       if i.startswith("fonts/") and i.lower().endswith((".ttf", ".otf", ".otc"))
                       and i != ZZ_FONT]
        # 引擎默认字体也兜住，防止个别界面回落到 DejaVu
        _zz_targets += ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf"]

        _zz_map = config.font_replacement_map
        for _fn in _zz_targets:
            for _key in (_fn, _fn.rsplit("/", 1)[-1]):
                for _b in (False, True):
                    for _i in (False, True):
                        _zz_map[(_key, _b, _i)] = (ZZ_FONT, _b, _i)
