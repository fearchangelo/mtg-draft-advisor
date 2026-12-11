#!/usr/bin/env bash
# Builds sim/build/lambda: the Forge game runner as an AWS Lambda (Java 21) package.
#   lib/forge.jar        Forge (the mimimagic fork), jar with dependencies
#   forge/arc/*.class    PodRunner
#   res/                 the parts of Forge's res/ a game needs
# FORGE_HOME points at a built mimimagic checkout (mvn -pl forge-gui-desktop -am package).
set -euo pipefail
cd "$(dirname "$0")"
FORGE_HOME="${FORGE_HOME:-$HOME/dev/mercor/johto/forge-arc}"
JAR="$FORGE_HOME/forge-gui-desktop/target/forge-gui-desktop-2.0.17-SNAPSHOT-jar-with-dependencies.jar"
OUT=build/lambda
rm -rf build && mkdir -p "$OUT/lib" "$OUT/res"
cp "$JAR" "$OUT/lib/forge.jar"
javac --release 17 -nowarn -cp "$OUT/lib/forge.jar" -d "$OUT" src/forge/arc/PodRunner.java
# Card scripts, editions, formats, AI profiles, tokens and defaults; no art, music, quests or translations.
for d in ai blockdata cardsfolder defaults editions effects formats lists mimimagic setlookup tokenscripts draft; do
  cp -R "$FORGE_HOME/forge-gui/res/$d" "$OUT/res/"
done
mkdir -p "$OUT/res/languages" && cp "$FORGE_HOME/forge-gui/res/languages/en-US.properties" "$OUT/res/languages/"
du -sh "$OUT"
