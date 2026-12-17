#!/bin/sh
# Populates /mirror (a named volume) with provider packages, so later jobs can `tofu init` without downloading.
# Trusted job: started only by the runner, with a provider list taken from the RUNNER's environment.
# MIRROR_PROVIDERS="hashicorp/aws=~> 5.0;hashicorp/random=~> 3.0"
set -eu
unset TF_CLI_CONFIG_FILE            # mirroring always talks to the registry directly
mkdir -p /tmp/m && cd /tmp/m
{
  echo 'terraform {'
  echo '  required_providers {'
  OLDIFS="$IFS"; IFS=';'
  for item in $MIRROR_PROVIDERS; do
    src="${item%%=*}"; con="${item#*=}"; name="${src##*/}"
    echo "    $name = { source = \"$src\", version = \"$con\" }"
  done
  IFS="$OLDIFS"
  echo '  }'
  echo '}'
} > main.tf
tofu providers mirror /mirror

# CLI config for later jobs: mirrored providers come ONLY from this read-only mirror, everything else from the registry.
inc=""
OLDIFS="$IFS"; IFS=';'
for item in $MIRROR_PROVIDERS; do src="${item%%=*}"; inc="${inc:+$inc, }\"registry.opentofu.org/$src\""; done
IFS="$OLDIFS"
cat > /mirror/tofurc <<CFG
provider_installation {
  filesystem_mirror {
    path    = "/mirror"
    include = [$inc]
  }
  direct {
    exclude = [$inc]
  }
}
CFG
echo "--- mirrored:"
find /mirror -name '*.zip' -o -name '*.json' | sed 's#^/mirror/##' | sort
