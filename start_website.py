import argparse
import functools
import http.server
from pathlib import Path
import threading
import webbrowser


def main():
    parser = argparse.ArgumentParser(description="Open the downloaded Okmok website.")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent
    if not (directory / "index.html").is_file():
        raise SystemExit("Extract the entire website first and keep the launcher beside index.html.")
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        url = f"http://127.0.0.1:{server.server_port}/#overview"
        print(f"Okmok website: {url}", flush=True)
        print("Keep this window open while viewing the website. Press Control+C to stop.", flush=True)
        if not args.no_browser:
            threading.Timer(0.4, lambda: webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("Website closed.")


if __name__ == "__main__":
    main()
