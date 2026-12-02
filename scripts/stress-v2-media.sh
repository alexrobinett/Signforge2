#!/bin/sh
# The media of the stress-v2 torture playlist and capacity ladder, kept out of git (large, and the photos are third-party).
#
#   sh scripts/stress-v2-media.sh             fetch the canonical set into examples/stress-v2/media and spike/stress-v2/ladder/media
#   sh scripts/stress-v2-media.sh --generate  make a new set there with curl and ffmpeg (libx264, libx265, libsvtav1)
#
# Fetching downloads the two tarballs of release $release with gh (logged in, or GH_TOKEN set) and checks every file
# against the media.sha256 beside each media directory. Generating is for making a new version (examples/stress-v2/README.md).
set -e
release=stress-v2-media-v1
root=$(cd "$(dirname "$0")/.." && pwd)
content=$root/examples/stress-v2/media
ladder=$root/spike/stress-v2/ladder/media
mkdir -p "$content" "$ladder"

if [ "$1" = --generate ]; then
  # Three procedural scenes, rendered once at 1920x1080 60 fps, 8 s, losslessly; every clip and still is made from them.
  work=${TMPDIR:-/tmp}/stress-v2-render
  mkdir -p "$work"
  lossless="-c:v libx264 -qp 0 -preset ultrafast -pix_fmt yuv420p"
  # Aurora: two slow gradient fields, one spiralling and one circular, screened together and blurred soft.
  [ -f "$work/aurora.mkv" ] || ffmpeg -v error -y \
    -f lavfi -i "gradients=s=1920x1080:r=60:d=8:c0=0x050816:c1=0x0e3b5c:c2=0x1aa39a:c3=0x0a1030:c4=0x5b2a86:c5=0x050816:n=6:speed=0.012:type=spiral:seed=11" \
    -f lavfi -i "gradients=s=1920x1080:r=60:d=8:c0=0x000000:c1=0x000000:c2=0xff7a59:c3=0x000000:n=4:speed=0.008:type=circular:seed=4" \
    -filter_complex "[0][1]blend=all_mode=screen:all_opacity=0.55,gblur=sigma=40" $lossless "$work/aurora.mkv"
  # Ember: a slow zoom into the Mandelbrot set's seahorse valley, its detail gilded by a moving gradient.
  [ -f "$work/ember.mkv" ] || ffmpeg -v error -y \
    -f lavfi -i "mandelbrot=s=1920x1080:r=60:start_scale=0.05:end_scale=0.002:end_pts=480:maxiter=400:outer=normalized_iteration_count:inner=black:start_x=-0.743643887037158704752191506114774:start_y=-0.131825904205311970493132056385139" \
    -f lavfi -i "gradients=s=1920x1080:r=60:c0=0xffb347:c1=0xff5e62:c2=0x7b2ff7:c3=0x00c6ff:n=4:speed=0.006:type=linear:seed=9" \
    -filter_complex "[0]format=gray,curves=all='0/0 0.5/0.08 0.85/0.5 1/1',gblur=sigma=1.2,format=gbrp[m];[1]format=gbrp[g];[m][g]blend=all_mode=multiply,format=yuv420p" \
    -t 8 $lossless "$work/ember.mkv"
  # Bloom: a cellular automaton's growth as glowing light trails, tinted by a drifting gradient.
  [ -f "$work/bloom.mkv" ] || ffmpeg -v error -y \
    -f lavfi -i "life=s=240x135:mold=25:r=15:ratio=0.12:death_color=#000000:life_color=#ffffff:mold_color=#000000:seed=5" \
    -f lavfi -i "gradients=s=1920x1080:r=60:c0=0x00d4ff:c1=0x7b2ff7:c2=0xff5ea8:n=3:speed=0.005:type=linear:seed=2" \
    -filter_complex "[0]format=gray,fps=60,tmix=frames=4,scale=1920:1080:flags=bicubic,gblur=sigma=5,lagfun=decay=0.97,format=gbrp[m];[1]format=gbrp[g];[m][g]blend=all_mode=multiply,eq=brightness=0.04:contrast=1.6,format=yuv420p" \
    -t 8 $lossless "$work/bloom.mkv"

  # The playlist's clips, inside the video spec (VIDEO_SPEC: H.264 High, 1080p, 30 fps, 10 Mbit/s), with a little film grain.
  h264="-c:v libx264 -preset slow -profile:v high -pix_fmt yuv420p -movflags +faststart -an"
  for s in aurora ember bloom; do
    [ -f "$content/$s-1080p30.mp4" ] || ffmpeg -v error -y -i "$work/$s.mkv" -vf "fps=30,noise=alls=4:allf=t" \
      $h264 -level 4.1 -b:v 8M -maxrate 9M -bufsize 16M "$content/$s-1080p30.mp4"
    [ -f "$content/$s-portrait-1080p30.mp4" ] || ffmpeg -v error -y -i "$work/$s.mkv" -vf "transpose=1,fps=30,noise=alls=4:allf=t" \
      $h264 -level 4.1 -b:v 8M -maxrate 9M -bufsize 16M "$content/$s-portrait-1080p30.mp4"
  done
  # Stills from the scenes, at 4K.
  [ -f "$content/ember-4k.jpg" ] || ffmpeg -v error -y -ss 6 -i "$work/ember.mkv" -frames:v 1 -vf "scale=3840:2160:flags=lanczos,noise=alls=3" -q:v 2 "$content/ember-4k.jpg"
  [ -f "$content/aurora-4k.jpg" ] || ffmpeg -v error -y -ss 3 -i "$work/aurora.mkv" -frames:v 1 -vf "scale=3840:2160:flags=lanczos,noise=alls=3" -q:v 2 "$content/aurora-4k.jpg"
  # Photos from picsum.photos (Unsplash licence), the same as examples/stress.
  get() { [ -f "$content/$4.jpg" ] || curl -fsL -o "$content/$4.jpg" "https://picsum.photos/id/$1/$2/$3.jpg"; }
  get 1015 3840 2160 river-4k
  get 1036 3840 2160 snow-4k
  get 292 3840 2160 kitchen-4k
  get 429 1920 1080 berries-1080
  get 1080 1920 1080 strawberries-1080
  cp "$root"/examples/demo/media/bottle-*.svg "$content/"

  # The ladder's video wall: the three scenes cut together (4 s each, 12 s), scaled to 4K with fine grain, in the codecs,
  # sizes and rates the boxes differ on. None of these is inside the video spec; they play only in the ladder page.
  reel() {
    out=$ladder/$1.mp4 size=$2 rate=$3
    [ -f "$out" ] && return
    shift 3
    ffmpeg -v error -y -i "$work/aurora.mkv" -i "$work/ember.mkv" -i "$work/bloom.mkv" -filter_complex \
      "[0]trim=0:4,setpts=PTS-STARTPTS[a];[1]trim=0:4,setpts=PTS-STARTPTS[b];[2]trim=0:4,setpts=PTS-STARTPTS[c];[a][b][c]concat=n=3,fps=$rate,scale=$size:flags=lanczos,noise=alls=5:allf=t,format=yuv420p" \
      -movflags +faststart -an "$@" "$out"
  }
  reel h264-1080p30 1920:1080 30 -c:v libx264 -preset slow -profile:v high -level 4.1 -b:v 10M -maxrate 12M -bufsize 20M
  reel h264-1080p60 1920:1080 60 -c:v libx264 -preset slow -profile:v high -level 4.2 -b:v 15M -maxrate 18M -bufsize 30M
  reel h264-2160p30 3840:2160 30 -c:v libx264 -preset medium -profile:v high -level 5.1 -b:v 25M -maxrate 30M -bufsize 50M
  reel h264-2160p60 3840:2160 60 -c:v libx264 -preset medium -profile:v high -level 5.2 -b:v 40M -maxrate 48M -bufsize 80M
  reel hevc-2160p30 3840:2160 30 -c:v libx265 -preset fast -tag:v hvc1 -b:v 15M -x265-params log-level=error
  reel hevc-2160p60 3840:2160 60 -c:v libx265 -preset fast -tag:v hvc1 -b:v 25M -x265-params log-level=error
  reel av1-2160p30 3840:2160 30 -c:v libsvtav1 -preset 8 -b:v 12M
  reel av1-2160p60 3840:2160 60 -c:v libsvtav1 -preset 8 -b:v 20M
  for f in river-4k snow-4k kitchen-4k berries-1080 strawberries-1080 ember-4k aurora-4k; do cp "$content/$f.jpg" "$ladder/"; done
  for f in archivo/600 archivo/800 inter/400 inter/600; do cp "$root/fonts/${f%/*}/${f#*/}-normal.woff2" "$ladder/${f%/*}-${f#*/}.woff2"; done
  for f in archivo inter; do cp "$root/fonts/$f/OFL.txt" "$ladder/$f-OFL.txt"; done

  # HDR10: two scenes graded straight into PQ on BT.2020 at 16 bits (this ffmpeg has no zscale): signal v in 0..1 maps to
  # 203 nits (HDR reference white) at 0.85 along a 2.2 curve, then on up to 1500 nits, so the brightest detail, the
  # fractal's sparks and the aurora's flare, sits far above SDR white. Then 4K 30 fps, 10-bit 4:2:0, 6 s.
  nits="if(lte(val/maxval\,0.85)\,203*pow(val/maxval/0.85\,2.2)\,203+(val/maxval-0.85)/0.15*1297)"
  pq="maxval*pow((0.8359375+18.8515625*pow(($nits)/10000\,0.1593017578125))/(1+18.6875*pow(($nits)/10000\,0.1593017578125))\,78.84375)"
  grade="lutrgb=r='$pq':g='$pq':b='$pq'"
  [ -f "$work/hdr-ember.mkv" ] || ffmpeg -v error -y \
    -f lavfi -i "mandelbrot=s=1920x1080:r=30:start_scale=0.05:end_scale=0.004:end_pts=180:maxiter=400:outer=normalized_iteration_count:inner=black:start_x=-0.743643887037158704752191506114774:start_y=-0.131825904205311970493132056385139" \
    -f lavfi -i "gradients=s=1920x1080:r=30:c0=0xffb347:c1=0xff5e62:c2=0x7b2ff7:c3=0x00c6ff:n=4:speed=0.012:type=linear:seed=9" \
    -filter_complex "[0]format=gray16le,curves=all='0/0 0.5/0.08 0.85/0.5 1/1',gblur=sigma=1.2,format=gbrp16le[m];[1]format=gbrp16le[g];[m][g]blend=all_mode=multiply,$grade" \
    -t 6 -c:v ffv1 "$work/hdr-ember.mkv"
  [ -f "$work/hdr-aurora.mkv" ] || ffmpeg -v error -y \
    -f lavfi -i "gradients=s=1920x1080:r=30:d=6:c0=0x050816:c1=0x0e3b5c:c2=0x1aa39a:c3=0x0a1030:c4=0x5b2a86:c5=0x050816:n=6:speed=0.024:type=spiral:seed=11" \
    -f lavfi -i "gradients=s=1920x1080:r=30:d=6:c0=0x000000:c1=0x000000:c2=0xffd2a0:c3=0x000000:n=4:speed=0.016:type=circular:seed=4" \
    -filter_complex "[0]format=gbrp16le[a];[1]format=gbrp16le[b];[a][b]blend=all_mode=screen,gblur=sigma=40,$grade" \
    -c:v ffv1 "$work/hdr-aurora.mkv"
  # This ffmpeg takes colour tags from the frames, not from -color_trc and the like: set them on the frames.
  to10="scale=3840:2160:flags=lanczos:out_color_matrix=bt2020:out_range=tv,format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv"
  hdr() {
    out=$ladder/$1.mp4 src=$2
    [ -f "$out" ] && return
    shift 2
    ffmpeg -v error -y -i "$work/$src.mkv" -vf "$to10" -movflags +faststart+write_colr -an "$@" "$out"
  }
  svthdr="mastering-display=G(0.17,0.797)B(0.131,0.046)R(0.708,0.292)WP(0.3127,0.329)L(1000,0.0001):content-light=1500,400"
  x265hdr="log-level=error:hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1500,400"
  for s in ember aurora; do
    hdr hdr-$s-hevc hdr-$s -c:v libx265 -preset fast -tag:v hvc1 -b:v 20M -x265-params "$x265hdr"
    hdr hdr-$s-av1 hdr-$s -c:v libsvtav1 -preset 8 -b:v 15M -svtav1-params "$svthdr"
    hdr hdr-$s-vp9 hdr-$s -c:v libvpx-vp9 -profile:v 2 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 20M
  done
  [ -f "$ladder/hdr-ember.avif" ] || ffmpeg -v error -y -ss 4 -i "$work/hdr-ember.mkv" -frames:v 1 \
    -vf "$to10" -c:v libsvtav1 -crf 24 "$ladder/hdr-ember.avif"
  echo "stress-v2 media generated: not the canonical set until it is published as a new release"
  exit 0
fi

# sha256sum where there is one (Linux, recent macOS), else shasum.
check() { (cd "$1" && if command -v sha256sum >/dev/null; then sha256sum --quiet -c "$2"; else shasum -a 256 --quiet -c "$2"; fi) }

if check "$content" ../media.sha256 >/dev/null 2>&1 && check "$ladder" ../media.sha256 >/dev/null 2>&1; then
  echo "stress-v2 media ready ($release)"
  exit 0
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gh release download "$release" --repo alexrobinett/Signforge2 --pattern '*.tar.gz' --dir "$tmp"
for part in content ladder; do
  mkdir "$tmp/$part"
  tar -xzf "$tmp/stress-v2-$part.tar.gz" -C "$tmp/$part"
done
check "$tmp/content" "$content/../media.sha256"
check "$tmp/ladder" "$ladder/../media.sha256"
cp "$tmp"/content/* "$content/"
cp "$tmp"/ladder/* "$ladder/"
echo "stress-v2 media ready ($release)"
