#!/usr/bin/env python3
"""
Entry point wrapper for PyInstaller binary.
This ensures the vicoa package is properly set up before running the CLI.
"""

import sys

if __name__ == "__main__":
    # When frozen by PyInstaller, sys._MEIPASS contains the extracted bundle directory
    # PyInstaller's bootloader automatically adds it to sys.path, so we don't need to
    # manipulate sys.path here unless there are conflicts

    # The pty host stays out of the CLI: it outlives app updates, so it must
    # load all it needs at startup and nothing more (see vicoa.terminal.host).
    if sys.argv[1:2] == ["pty-host"]:
        from vicoa.terminal.host import main as pty_host_main

        sys.exit(pty_host_main(sys.argv[2:]))

    # Import and run the CLI
    from vicoa.cli import main

    sys.exit(main())
