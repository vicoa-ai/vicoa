#!/bin/sh
# Runs public/install.sh in throwaway home folders and checks what it leaves
# behind. A stand-in `curl` serves a tiny fake package, so nothing is downloaded.
#
#   sh apps/web/scripts/check-install.sh
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
installer="$here/../public/install.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/vicoa-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT INT TERM

mkdir -p "$work/fake/package/bin" "$work/tools"
printf '#!/bin/sh\necho "fake vicoa $*"\n' > "$work/fake/package/bin/vicoa"
chmod +x "$work/fake/package/bin/vicoa"
tar -czf "$work/vicoa.tgz" -C "$work/fake" package
integrity="sha512-$(openssl dgst -sha512 -binary "$work/vicoa.tgz" | openssl base64 -A)"
printf '{"version":"9.9.9","dist":{"integrity":"%s","tarball":"https://fake.invalid/vicoa.tgz"}}' \
  "$integrity" > "$work/manifest.json"
cat > "$work/tools/curl" <<EOF
#!/bin/sh
out=""
while [ \$# -gt 1 ]; do
  [ "\$1" = -o ] && out="\$2"
  shift
done
case "\$1" in
  *.tgz) cp "$work/vicoa.tgz" "\$out" ;;
  *) cat "$work/manifest.json" ;;
esac
EOF
chmod +x "$work/tools/curl"

base_path="$work/tools:/usr/bin:/bin:/usr/sbin:/sbin"
failed=0
n=0

# A new home folder for the next case, in $home.
new_home() { n=$((n + 1)); home="$work/home$n"; mkdir -p "$home"; }
# install <login shell> <PATH> [VAR=value...]
install() {
  shell="$1"; path="$2"; shift 2
  env -i HOME="$home" SHELL="$shell" PATH="$path" "$@" sh "$installer" > "$home/log" 2>&1 ||
    { echo "installer failed:"; cat "$home/log"; failed=1; }
}
check() {
  name="$1"; shift
  if "$@"; then echo "ok    $name"; else echo "FAIL  $name"; sed 's/^/      /' "$home/log"; failed=1; fi
}
says() { grep -qF "$1" "$home/log"; }
silent_on() { ! says "$1"; }
count_is() { [ "$(grep -cF "$2" "$3" 2>/dev/null || true)" = "$1" ]; }

line='export PATH="$HOME/.local/bin:$PATH"'

new_home
install /bin/zsh "$base_path"
check "the launcher runs the installed version" \
  test "$(HOME="$home" "$home/.local/bin/vicoa" hi)" = "fake vicoa hi"
check "zsh: PATH is set in .zshrc" count_is 1 "$line" "$home/.zshrc"
check "zsh: says to open a new terminal" says "Open a new terminal"
install /bin/zsh "$base_path"
check "zsh: a second install doesn't add it twice" count_is 1 "$line" "$home/.zshrc"

new_home
install /bin/bash "$base_path"
if [ "$(uname -s)" = Darwin ]; then
  check "bash on macOS: .bash_profile" count_is 1 "$line" "$home/.bash_profile"
  new_home
  echo '# mine' > "$home/.profile"
  install /bin/bash "$base_path"
  check "bash on macOS: an existing .profile is used" count_is 1 "$line" "$home/.profile"
  check "bash on macOS: and not hidden by a new .bash_profile" test ! -e "$home/.bash_profile"
else
  check "bash on Linux: .bashrc" count_is 1 "$line" "$home/.bashrc"
fi
check "bash: a new terminal finds vicoa" test \
  "$(env -i HOME="$home" PATH="$base_path" TERM=dumb bash -lic 'command -v vicoa' 2>/dev/null ||
     env -i HOME="$home" PATH="$base_path" TERM=dumb bash -ic 'command -v vicoa' 2>/dev/null)" \
  = "$home/.local/bin/vicoa"

new_home
install /usr/bin/fish "$base_path"
check "fish: its own config file" count_is 1 'fish_add_path' "$home/.config/fish/conf.d/vicoa.fish"

new_home
install /bin/zsh "$base_path" VICOA_NO_MODIFY_PATH=1
check "opt-out: the profile is left alone" test ! -e "$home/.zshrc"
check "opt-out: says what to add" says "$line"

new_home
mkdir -p "$home/.zshrc"
install /bin/zsh "$base_path"
check "a profile that can't be written falls back to saying what to add" says "$line"

new_home
install /bin/zsh "$home/.local/bin:$base_path"
check "already on PATH: the profile is left alone" test ! -e "$home/.zshrc"
check "already on PATH: ready to run" says "Run 'vicoa' to get started"

new_home
npm_bin="$home/npm/bin"
mkdir -p "$npm_bin" "$home/npm/lib/node_modules/@vicoa/cli/bin"
printf '#!/bin/sh\n' > "$home/npm/lib/node_modules/@vicoa/cli/bin/vicoa.js"
chmod +x "$home/npm/lib/node_modules/@vicoa/cli/bin/vicoa.js"
ln -s ../lib/node_modules/@vicoa/cli/bin/vicoa.js "$npm_bin/vicoa"
install /bin/zsh "$npm_bin:$home/.local/bin:$base_path"
check "an npm copy that comes first is reported" says "still runs that one: $npm_bin/vicoa"
check "with the command that removes it" says "Remove it with: npm uninstall -g @vicoa/cli"
install /bin/zsh "$npm_bin:$base_path"
check "an npm copy that new terminals skip is reported too" says "still installed: $npm_bin/vicoa"

new_home
mkdir -p "$home/.local/bin" "$home/uv-tool"
echo "uv's own file" > "$home/uv-tool/vicoa"
chmod +x "$home/uv-tool/vicoa"
ln -s "$home/uv-tool/vicoa" "$home/.local/bin/vicoa"
install /bin/zsh "$home/.local/bin:$base_path"
check "a symlink of the same name is replaced" test ! -L "$home/.local/bin/vicoa"
check "and the file it pointed at is untouched" grep -q "uv's own file" "$home/uv-tool/vicoa"
check "with no word about another copy" silent_on "nother"

exit "$failed"
