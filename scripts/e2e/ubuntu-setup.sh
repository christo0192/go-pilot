#!/usr/bin/env bash
# Root part of the Ubuntu jobs: a new Linux user without any of the runner's own set-up, and a local copy of this
# repository as "GitHub". $1 = checked-out repository, $2 = commit under test
set -euo pipefail
repo="$1"; commit="$2"; user=owner
useradd -m -s /bin/bash "$user"
printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$user" > /etc/sudoers.d/e2e-owner
usermod -aG docker "$user" 2>/dev/null || true
loginctl enable-linger "$user"
# The installer must bring its own Node, as on a new machine. The harness keeps the runner's, out of everyone's PATH.
mkdir -p /opt/harness && cp -L "$(command -v node)" /opt/harness/node
rm -f /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
if command -v node; then echo "there is still a Node on this machine" >&2; fi
uid="$(id -u "$user")"
for _ in $(seq 1 100); do [[ -S "/run/user/$uid/bus" ]] && break; sleep 0.1; done
[[ -S "/run/user/$uid/bus" ]] || { echo "no user manager for the test user" >&2; exit 1; }
# Everything the test user starts stays inside what the owner's Linux has free (7,273 of 7,940 MB, E29), so that no
# test can take the runner down.
systemctl set-property --runtime "user@$uid.service" MemoryMax=7273M MemorySwapMax=0
sysctl -qw kernel.dmesg_restrict=0
git clone --quiet --bare "$repo" "/home/$user/remote.git"
git -C "/home/$user/remote.git" fetch --quiet "$repo" "$commit"
git -C "/home/$user/remote.git" update-ref refs/heads/main "$commit"
git -C "/home/$user/remote.git" symbolic-ref HEAD refs/heads/main
mkdir -p "/home/$user/harness" && cp -R "$repo/scripts" "$repo/package.json" "$repo/config" "/home/$user/harness/"
chown -R "$user:$user" "/home/$user"
