"""Aplica la sintaxis vFPC Source a los ficheros source/*.txt.

Sublime Text asigna .txt a "Plain Text" y no permite mapear una sintaxis a una
extensión ya usada, así que se aplica por ruta al abrir el fichero. Si algún día
abres un .txt de esa carpeta con otra sintaxis a mano, se respeta: sólo se
cambia desde texto plano.
"""

import os
import re

import sublime
import sublime_plugin

SYNTAX = "Packages/User/vFPC Source.sublime-syntax"

# <...>/source/LEMD.txt, LEBG.txt, _ARCHIVO-MADRE.txt
SOURCE_NAME = re.compile(r"^(?:[A-Za-z]{4}|_.*)\.txt$")


def _is_vfpc_source(path):
    if not path:
        return False
    normalized = path.replace("\\", "/")
    if "/source/" not in normalized:
        return False
    return bool(SOURCE_NAME.match(os.path.basename(normalized)))


class VfpcSourceSyntaxListener(sublime_plugin.EventListener):
    def on_load(self, view):
        self._apply(view)

    def on_activated(self, view):
        # Cubre ficheros que ya estaban abiertos al instalar el plugin.
        self._apply(view)

    def _apply(self, view):
        if not _is_vfpc_source(view.file_name()):
            return
        current = view.settings().get("syntax") or ""
        if current == SYNTAX or "Plain text" not in current:
            return
        view.assign_syntax(SYNTAX)
