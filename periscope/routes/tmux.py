"""POST /api/tmux/restore — start the tmux server when none is running.

When the tmux server dies (e.g. macOS coalition kill during a Force Quit),
starting a detached default session from periscope lets tmux-continuum's
`@continuum-restore` bring the last saved layout back without opening a
terminal. No-op when a server is already running so double-clicks or racing
tabs never spawn a stray session.
"""

from fastapi import APIRouter, HTTPException

from periscope import tmux

router = APIRouter()


@router.post("/api/tmux/restore")
def restore_tmux():
    try:
        status = tmux.start_server()
    except RuntimeError as e:
        raise HTTPException(500, str(e)) from e
    return {"ok": True, "status": status}
