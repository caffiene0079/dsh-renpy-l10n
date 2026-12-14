# ============================================================================
#  zz_probe_dump.rpy -- inventory probe for Persona 4 Rise Gaiden 1.2 (Ren'Py 8.3.2)
#  Reads the ENGINE's own structures (not a hand-rolled parser) and dumps JSON:
#    dialogue  : renpy.game.script.translator.file_translates  (say + menu blocks, with loc ids)
#    strings   : renpy.translation.scanstrings.scan()          (_()-wrapped strings only)
#    screens   : walk renpy.ast.Screen -> SL2 AST              (bare literals: text/textbutton/...)
#  Run with:  python <basedir>\<entry>.py <basedir> test zz_dump --savedir <tmp>
#  Delete this file (+ its .rpyc) when done; it is analysis-only.
# ============================================================================

init -1000 python:
    ZZ_OUT = None

init 999 python:

    def zz_dump(name):

        import io, json, os, traceback

        out = { "meta": {}, "dialogue": [], "strings": [], "menu_strings": [], "screens": [], "fonts": [] }
        errs = []

        def put(path, value):
            out["meta"][path] = value

        try:
            put("basedir", renpy.config.basedir)
            put("gamedir", renpy.config.gamedir)
            put("name", str(renpy.config.name))
            put("version", str(renpy.config.version))
            put("save_directory", str(renpy.config.save_directory))
            put("language", str(config.language))
            put("preferences_language", str(renpy.game.preferences.language))
            put("tl_directory", str(renpy.config.tl_directory))
            put("has_voice", bool(renpy.config.has_voice))
            put("renpy_version", ".".join(str(x) for x in renpy.version_tuple))
            try:
                put("gui_text_font", str(renpy.store.gui.text_font))
                put("gui_interface_text_font", str(renpy.store.gui.interface_text_font))
                put("gui_name_text_font", str(renpy.store.gui.name_text_font))
                put("gui_choice_button_text_font", str(renpy.store.gui.choice_button_text_font))
            except Exception:
                errs.append("gui:* " + traceback.format_exc())
        except Exception:
            errs.append("meta " + traceback.format_exc())

        # ---- 1) dialogue + menu blocks, straight from the translator ----------
        try:
            T = renpy.game.script.translator
            put("file_translates_count", len(T.file_translates))
            put("default_translates_count", len(T.default_translates))
            for filename in sorted(T.file_translates):
                for label, t in T.file_translates[filename]:
                    rec = {
                        "file": str(filename),
                        "label": str(label) if label is not None else "",
                        "id": str(t.identifier),
                        "line": int(getattr(t, "linenumber", 0) or 0),
                        "kind": type(t).__name__,
                        "codes": [],
                        "who": "",
                        "what": "",
                        "menu": [],
                        "with": str(getattr(t, "with_", "") or ""),
                    }
                    if isinstance(t, renpy.ast.TranslateSay):
                        rec["who"] = str(t.who or "")
                        rec["what"] = str(t.what or "")
                        rec["codes"] = [ t.get_code() ]
                    for n in (getattr(t, "block", None) or [ ]):
                        try:
                            rec["codes"].append(n.get_code())
                        except Exception:
                            errs.append("get_code %s" % rec["id"] + traceback.format_exc())
                        if isinstance(n, renpy.ast.Say) and not rec["what"]:
                            rec["who"] = str(n.who or "")
                            rec["what"] = str(n.what or "")
                        if isinstance(n, renpy.ast.Menu):
                            for item in (getattr(n, "items", None) or [ ]):
                                try:
                                    rec["menu"].append(str(item[0]))
                                except Exception:
                                    pass
                    out["dialogue"].append(rec)
        except Exception:
            errs.append("dialogue " + traceback.format_exc())

        # ---- 2) _() strings --------------------------------------------------
        try:
            import renpy.translation.scanstrings as ss
            seen = set()
            for s in ss.scan(-9999, 9999, False):
                key = (str(s.text), str(s.filename), int(getattr(s, "line", 0) or 0))
                if key in seen:
                    continue
                seen.add(key)
                out["strings"].append({
                    "text": str(s.text),
                    "file": str(s.filename),
                    "line": int(getattr(s, "line", 0) or 0),
                    "priority": int(getattr(s, "priority", 0) or 0),
                    "common": bool(getattr(s, "common", False)),
                })
        except Exception:
            errs.append("strings " + traceback.format_exc())

        # ---- 2b) menu / user-statement strings (the string table) ------------
        try:
            T = renpy.game.script.translator
            put("additional_strings_files", len(T.additional_strings))
            for fn, lst in T.additional_strings.items():
                for (line, s) in lst:
                    out["menu_strings"].append({
                        "text": str(s),
                        "file": str(fn),
                        "line": int(line or 0),
                    })
            put("languages_seen", sorted(str(x) for x in getattr(T, "languages", set())))
            put("defer_tl_scripts", bool(renpy.config.defer_tl_scripts))
        except Exception:
            errs.append("additional_strings " + traceback.format_exc())

        # ---- 3) screen literals (bare text not wrapped in _()) ---------------
        try:
            import renpy.ast as RA
            stmts = getattr(renpy.game.script, "all_stmts", None) or [ ]

            def is_literal(expr):
                s = str(expr).strip()
                return (len(s) >= 2 and s[0] == '"' and s[-1] == '"')

            def walk(node, screen_name, depth=0):
                if node is None or depth > 40:
                    return
                if isinstance(node, RA.Screen):
                    walk(node.screen, getattr(node.screen, "name", ""), depth + 1)
                    return
                try:
                    from renpy.sl2.slast import SLDisplayable, SLBlock, SLScreen, SLIf, SLFor, SLUse
                except Exception:
                    SLDisplayable = SLBlock = SLScreen = SLIf = SLFor = SLUse = ()
                if isinstance(node, SLScreen):
                    for c in (getattr(node, "children", None) or [ ]):
                        walk(c, getattr(node, "name", screen_name), depth + 1)
                    return
                if isinstance(node, SLDisplayable):
                    nm = str(getattr(node, "name", ""))
                    pos = list(getattr(node, "positional", None) or [ ])
                    if pos and is_literal(pos[0]) and nm in (
                            "text", "textbutton", "label", "input", "tooltip",
                            "grid", "vpgrid", "fixed", "frame", "button", "bar",
                            "vbar", "hbar", "imagebutton", "imagemap", "hotspot",
                            "timer", "add", "use", "text_displayable", "key"):
                        loc = getattr(node, "location", (None, None)) or (None, None)
                        out["screens"].append({
                            "screen": str(screen_name),
                            "displayable": nm,
                            "expr": str(pos[0]).strip(),
                            "file": str(loc[0]),
                            "line": int(loc[1] or 0),
                        })
                    for c in (getattr(node, "children", None) or [ ]):
                        walk(c, screen_name, depth + 1)
                    return
                for attr in ("children", "entries", "if_children", "else_children",
                             "block", "items", "entry"):
                    v = getattr(node, attr, None)
                    if isinstance(v, (list, tuple)):
                        for c in v:
                            if isinstance(c, (list, tuple)):
                                for cc in c:
                                    walk(cc, screen_name, depth + 1)
                            else:
                                walk(c, screen_name, depth + 1)

            for st in stmts:
                if isinstance(st, RA.Screen):
                    walk(st, getattr(getattr(st, "screen", None), "name", ""))
        except Exception:
            errs.append("screens " + traceback.format_exc())

        # ---- 4) font files available ----------------------------------------
        try:
            for fn in renpy.list_files():
                if fn.lower().endswith((".ttf", ".otf", ".ttc")):
                    out["fonts"].append(str(fn))
            put("screens_declared", [ [str(a), str(b), int(c or 0)]
                                      for (a, b, c) in getattr(renpy.dump, "screens", [ ]) ])
            put("translate_ignore_who", [str(x) for x in renpy.config.translate_ignore_who])
            put("translate_files", [str(x) for x in renpy.config.translate_files])
            put("archive_entries", len(getattr(renpy.loader, "lower_map", { })))
        except Exception:
            errs.append("fonts " + traceback.format_exc())

        out["meta"]["errors"] = errs

        # ---- write ----------------------------------------------------------
        path = ZZ_OUT or os.path.join(renpy.config.basedir, name)
        with io.open(path, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(out, ensure_ascii=False, indent=1))
        return path

init 500 python:
    config.label_overrides["splashscreen"] = "zz_probe_noop"
    config.has_autosave = False

label zz_probe_noop:
    return

testcase zz_dump:

    $ renpy.persistent.should_save_persistent = False
    $ _zz_path = zz_dump("zz_probe_dump.json")
    $ renpy.persistent.should_save_persistent = False
    $ renpy.quit()