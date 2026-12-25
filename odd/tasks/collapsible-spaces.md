# Herdr · Collapsible Spaces
Branch: feat/collapsible-spaces. Native layout, retain optional dictation.
## Specs
S1 “listo, me gusta, puede proceder a editar y aplicar todo” — approved Spaces proposal: pinned groups, machine/repo/worktree hierarchy, collapsible folders, search, counts, three densities, compact icon rail, temporary hover expansion, preserved native navigation.
S2 “es colapsable cosas?” / “listo, me gusta, puede proceder a editar y aplicar todo” — independent agent sections and subagents, current/all filter, collapse all, persist choices, keep attention and pane navigation.
S3 “Sí, editar e instalar” — integrate Spaces/Bandeja/Foco, resize, shortcut, backup before applying, preserve sessions and dictation.
S4 “y luego, pr al repo y merge”
## Tasks
T1 S1 worker Spaces — 612f46d, 5 tests passed
T2 S2 worker board — 02e0159, 8 tests passed
T3 S3 parent integration, verification and install — 26bd274, 19 tests passed
T4 S4 parent PR and merge — feat/collapsible-spaces → main
## Log
L1 como podriamos analizar para hace rmucho mas funcional, y ordenado los spaces? ... y la ux y ui en gneeral de este layout? puedes proponerme en un prototipo de html
L2 es colapsable cosas?
L3 listo, me gusta, puede proceder a editar y aplicar todo
L4 Sí, editar e instalar
L5 y luego, pr al repo y merge
L6 19 Node tests passed. Isolated and live Herdr checks passed, including the optional dictate layout. Reload warnings on long-running command listeners. Native mode and divider smoke checks passed. Fixed pending and open Spaces previews across mode changes.
