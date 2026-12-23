#!/bin/sh
# Inside the workflow's disposable Xvfb on an otherwise empty test account.
# Never reuse the calling desktop, media or clipboard.
set -eu
[ "${STILLCUT_VIRTUAL_DISPLAY:-}" = "$DISPLAY" ]
[ -n "$DISPLAY" ]
case "$DISPLAY" in :[0-9]*) ;; *) exit 2 ;; esac
[ -n "${XDG_DATA_HOME:-}" ]
[ ! -d "$XDG_DATA_HOME/app.stillcut.desktop" ]
test "$(id -u)" != 0
xdpyinfo | grep -q '1280x800 pixels'
xdpyinfo | grep -q 'The X.Org Foundation'
xdotool getdisplaygeometry
set -f
ffmpeg -version | head -1
openbox >/tmp/stillcut-wm.log 2>&1 &
wm=$!
sleep 1
xsetroot -solid '#baebff'
xmessage -center -buttons '' -timeout 105 'Synthetic X11 test display' >/dev/null 2>&1 &
message=$!
log="$HOME/stillcut.log"
stillcut-desktop >"$log" 2>&1 &
app=$!
finish() {
  code=$?
  trap - EXIT INT TERM
  if [ "$code" != 0 ]; then
    tail -30 "$log" | cut -c1-220
    xwininfo -root -tree | grep -i 'stillcut' | head -8 || true
  fi
  kill "$app" "$wm" "$message" 2>/dev/null || true
  exit "$code"
}
trap finish EXIT INT TERM
snap() {
  # Only the isolated, synthetic, offline development VM has this serial sink.
  if [ "${STILLCUT_GUEST_FRAMES:-}" = "1" ]; then
    echo "START_PICTURE_$1"
    xwd -root -silent | gzip -1 | base64
    echo "END_PICTURE_$1"
  fi
}
wait_file() {
  attempts=0
  until [ "$attempts" -gt 75 ]; do
    kill -0 "$app"
    file=$(find "$XDG_DATA_HOME" -type f -path "*/projects/*.$1" | head -1)
    if [ -n "$file" ] && [ -s "$file" ]; then echo "$file"; return; fi
    sleep 0.25
    attempts=$((attempts+1))
  done
  echo "Timed out waiting for $1" >&2
  return 1
}
# Check what WebKitGTK actually painted. A healthy MP4 alone will not catch
# a missing player dependency. Sample only the preview area of our Xvfb.
wait_color() {
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    pixels=$(ffmpeg -nostdin -v error -f x11grab -video_size 1280x800 -draw_mouse 0 -i "$DISPLAY" \
      -filter_threads 1 -vf 'crop=540:244:204:164,scale=32:20:flags=neighbor,format=rgb24' \
      -frames:v 1 -threads 1 -f rawvideo - |
      od -An -v -tu1 |
      awk -v r="$1" -v g="$2" -v b="$3" '
      { for (i=1;i<=NF;i++) {
          p[j++]=$i
          if (j==3) {
            j=0
            if ((p[0]-r)^2+(p[1]-g)^2+(p[2]-b)^2<800) n++
          }
        }
      } END{print n+0}')
    if [ "$pixels" -gt 190 ]; then
      echo "Editor rendered $pixels/640 reference pixels ($1 $2 $3)"
      return
    fi
    sleep 0.5
  done
  echo "Missing editor frame ($1 $2 $3)." >&2
  snap failed
  return 1
}
sleep 5
kill -0 "$app"
snap welcome
xdotool key Escape
sleep 1
snap launcher
xdotool key ctrl+shift+2
sleep 2
xdotool mousemove 257 141 mousedown 1
sleep 0.15
xdotool mousemove 893 488
sleep 0.15
xdotool mouseup 1
sleep 0.6
snap area
xdotool key Return
sleep 2
snap editor
still=$(wait_file png)
dims=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0:s=x "$still")
echo "Selected image $dims"
test "$dims" = 636x347
wait_color 186 235 255
# Record a moving window on the virtual screen. The default has no audio.
xdotool key ctrl+shift+6
sleep 3
snap recording
xdotool mousemove 100 200
sleep 0.35
xdotool mousemove 800 600
xsetroot -solid '#8649dc'
xmessage -geometry 200x80+60+35 -timeout 2 'Synthetic movement' >/dev/null 2>&1 &
sleep 2
# Check both ways of finishing. Older releases do not advertise the
# separate desktop action. Keep testing their original shortcut.
if [ "${CPU:-}" = arm64 ] && grep -qx 'Exec=stillcut-desktop --stop-recording' /usr/share/applications/app.stillcut.desktop.desktop; then
  timeout 10s stillcut-desktop --stop-recording
  echo "Sent the desktop Stop recording action"
else
  xdotool key ctrl+shift+6
fi
sleep 3
xsetroot -solid '#303030'
snap playback
clip=$(wait_file mp4)
ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,avg_frame_rate,duration -of default=noprint_wrappers=1 "$clip"
test "$(ffprobe -v error -show_entries stream=codec_name -of csv=p=0 "$clip")" = h264
ffmpeg -nostdin -loglevel error -xerror -threads 1 -i "$clip" -filter_threads 1 -vf 'scale=128:80' -f framemd5 "$HOME/frames"
test "$(grep -c '^0,' "$HOME/frames")" -ge 10
test "$(grep '^0,' "$HOME/frames" | cut -d, -f6 | sort -u | wc -l)" -gt 1
wait_color 186 235 255
xdotool key shift+Right shift+Right shift+Right shift+Right
wait_color 134 73 220
snap scrubbed
kill -0 "$app"
echo "STILLCUT_GUEST_PASSED"
