# syntax=docker/dockerfile:1
# The base image of the Brain and Sandbox Sprites on Sprites 2: only slow-moving tools. OpenCode,
# the Brain runtime, the fs agent, sshd config and host keys, Rex and the User's agents-config
# are installed at deploy or provision time. See README.md.
# 26.04, not 24.04: the Sandbox sshd config needs `PerSourcePenalties` (OpenSSH 9.8+); 24.04's
# OpenSSH 9.6 refuses it (verified live, ticket 71).
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

ARG MISE_VERSION=v2026.10.13
# The fingerprint of the key that signs mise's installer (https://mise.jdx.dev/installing-mise.html).
ARG MISE_FINGERPRINT=24853EC9F655CE80B48E6C3A8B81C9D17413A06D
ARG BUT_VERSION=0.22.3

SHELL ["/bin/bash", "-euo", "pipefail", "-c"]
ENV DEBIAN_FRONTEND=noninteractive \
    LANG=en_US.UTF-8 \
    TZ=Etc/UTC

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      sudo ca-certificates curl gnupg git git-lfs openssh-server openssh-client rsync ripgrep \
      fd-find jq xz-utils unzip build-essential python3 procps util-linux iproute2 less locales \
      tzdata sqlite3 \
      # GitButler's CLI links libdbus.
      libdbus-1-3 \
 && sed -i 's/^# *en_US.UTF-8 UTF-8/en_US.UTF-8 UTF-8/' /etc/locale.gen \
 && locale-gen \
 && update-locale LANG=en_US.UTF-8 \
 && ln -sf /usr/share/zoneinfo/Etc/UTC /etc/localtime \
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \
 # Every Sprite would share host keys made here; the provisioner makes one per Sprite.
 && rm -f /etc/ssh/ssh_host_* \
 && install -d -m 755 /run/sshd \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /var/log/apt /var/log/dpkg.log

# The Sprites base image's user: scripts assume sprite:sprite and HOME=/home/sprite.
RUN userdel --remove ubuntu \
 && groupadd --gid 1000 sprite \
 && useradd --uid 1000 --gid sprite --create-home --home-dir /home/sprite --shell /bin/bash sprite \
 && printf 'sprite ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/sprite \
 && chmod 0440 /etc/sudoers.d/sprite \
 && visudo -cf /etc/sudoers.d/sprite

# mise, through its signature-verified installer (as tooling/dogfood/setup-host.sh does). The
# installer checks the release's checksums itself.
RUN work=$(mktemp -d) \
 && export GNUPGHOME="$work/gnupg" && install -d -m 700 "$GNUPGHOME" \
 && gpg --batch --keyserver hkps://keys.openpgp.org --recv-keys "$MISE_FINGERPRINT" \
 && curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --retry 3 \
      --output "$work/install.sh.sig" https://mise.jdx.dev/install.sh.sig \
 && gpg --batch --output "$work/install.sh" --decrypt "$work/install.sh.sig" \
 && MISE_VERSION="$MISE_VERSION" MISE_INSTALL_PATH=/usr/local/bin/mise sh "$work/install.sh" \
 && rm -rf "$work" \
 # The transport's PATH names /usr/local/share/mise/shims, as on the Sprites base image. The
 # data lives in sprite's default mise directory, so shims resolve with or without MISE_DATA_DIR
 # and the sprite user can install more tools.
 && install -d -o sprite -g sprite /home/sprite/.local /home/sprite/.local/share /home/sprite/.local/share/mise \
 && ln -s /home/sprite/.local/share/mise /usr/local/share/mise \
 && install -d /etc/mise

COPY mise.toml /etc/mise/config.toml
COPY --chmod=0644 profile.sh /etc/profile.d/remote-opencode-base.sh
COPY --chmod=0755 check.sh /usr/local/lib/remote-opencode/check-base-image.sh

USER sprite
WORKDIR /home/sprite
# Sprites exec runs commands as the image's user but sets no HOME of its own (verified live).
ENV HOME=/home/sprite \
    USER=sprite \
    LOGNAME=sprite
ENV PATH=/home/sprite/.local/bin:/usr/local/share/mise/shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN mise install --yes \
 && mise reshim \
 && mise cache clear --yes \
 && rm -rf /home/sprite/.cache /home/sprite/.npm /tmp/*

# GitButler's CLI through its official installer, which verifies the release's signature.
RUN install -d /home/sprite/.local/bin \
 && work=$(mktemp -d) \
 && curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --retry 3 \
      --output "$work/metadata.json" "https://app.gitbutler.com/installers/info/linux/$(uname -m)" \
 && installer_url=$(python3 -c 'import json,sys; u=json.load(open(sys.argv[1]))["url"]; assert u.startswith("https://releases.gitbutler.com/"); print(u)' "$work/metadata.json") \
 && curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --retry 3 \
      --output "$work/installer" "$installer_url" \
 && chmod 700 "$work/installer" \
 && "$work/installer" "$BUT_VERSION" \
 && rm -rf "$work" /home/sprite/.cache /tmp/*

RUN /usr/local/lib/remote-opencode/check-base-image.sh
