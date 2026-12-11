package forge.arc;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import forge.GuiDesktop;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Plays a pod's single-elimination bracket in Forge: 4 quarterfinals, 2 semifinals and a final, one game each, Forge's
 * AI on both sides. Lives in {@code forge.arc} to reuse the mimimagic fork's {@link SelfPlay}.
 *
 * <p>Input: {@code {seed, set, players: [{name, cards: {name: count}}], quarterfinals: [[i, j] x4]}}. Output:
 * {@code {rounds: [{name, games: [{a, b, winner, log}]}], champion}}, where a, b and winner are player indexes and the
 * log is Forge's game log, with the two players called "a" and "b".
 *
 * <p>Run locally with {@code java -cp classes:forge.jar forge.arc.PodRunner <assets dir> <in.json> <out.json>}, or on
 * AWS Lambda with the handler {@code forge.arc.PodRunner::handle}, with {@code res/} next to the classes.
 */
public final class PodRunner {
    private static final Gson GSON = new Gson();
    private static final String[] ROUNDS = {"Quarterfinals", "Semifinals", "Final"};
    /** A game with no winner (a draw, or Forge's 180 s limit) is replayed with another shuffle. */
    private static final int ATTEMPTS = 3;
    private static boolean ready;

    private static synchronized void init(final String assets) {
        if (ready) {
            return;
        }
        final long t = System.currentTimeMillis();
        GuiBase.setInterface(new GuiDesktop() {
            @Override
            public String getAssetsDir() {
                return assets;
            }
        });
        FModel.initialize(null, preferences -> {
            preferences.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, true);
            preferences.setPref(FPref.UI_LANGUAGE, "en-US");
            return null;
        });
        ready = true;
        System.err.println("forge ready in " + (System.currentTimeMillis() - t) + " ms");
    }

    static JsonObject run(final JsonObject in) {
        final long seed = in.get("seed").getAsLong();
        final String set = in.get("set").getAsString();
        final JsonArray players = in.getAsJsonArray("players");
        JsonArray pairs = in.getAsJsonArray("quarterfinals");
        final JsonArray rounds = new JsonArray();
        int champion = -1;
        for (int r = 0; r < ROUNDS.length; r++) {
            final JsonArray games = new JsonArray();
            final JsonArray winners = new JsonArray();
            for (int i = 0; i < pairs.size(); i++) {
                final int a = pairs.get(i).getAsJsonArray().get(0).getAsInt();
                final int b = pairs.get(i).getAsJsonArray().get(1).getAsInt();
                final JsonObject game = play(seed * 1000 + r * 100 + i * 10, set, players, a, b, ROUNDS[r] + " " + (i + 1));
                games.add(game);
                winners.add(game.get("winner").getAsInt());
            }
            final JsonObject round = new JsonObject();
            round.addProperty("name", ROUNDS[r]);
            round.add("games", games);
            rounds.add(round);
            if (winners.size() == 1) {
                champion = winners.get(0).getAsInt();
            }
            pairs = new JsonArray();
            for (int i = 0; i + 1 < winners.size(); i += 2) {
                final JsonArray p = new JsonArray();
                p.add(winners.get(i));
                p.add(winners.get(i + 1));
                pairs.add(p);
            }
        }
        final JsonObject out = new JsonObject();
        out.add("rounds", rounds);
        out.addProperty("champion", champion);
        return out;
    }

    private static JsonObject play(final long seed, final String set, final JsonArray players, final int a, final int b,
            final String label) {
        JsonObject result = null;
        for (int attempt = 0; attempt < ATTEMPTS; attempt++) {
            final JsonObject g = new JsonObject();
            g.addProperty("id", label);
            g.addProperty("seed", seed + attempt);
            g.addProperty("set", set);
            g.addProperty("from_turn", 999); // no position snapshots
            g.add("a", players.get(a));
            g.add("b", players.get(b));
            final long t = System.currentTimeMillis();
            result = SelfPlay.play(g);
            System.err.println(label + " attempt " + (attempt + 1) + ": " + (result.has("winner") ? result.get("winner") : "no winner")
                    + " in " + (System.currentTimeMillis() - t) + " ms");
            if (result.has("winner")) {
                break;
            }
        }
        final JsonObject out = new JsonObject();
        out.addProperty("a", a);
        out.addProperty("b", b);
        // After three drawn games, call it for the player on the play in the last one.
        final String w = result.has("winner") ? result.get("winner").getAsString() : "a";
        out.addProperty("winner", "a".equals(w) ? a : b);
        out.addProperty("decided", result.has("winner"));
        out.add("log", result.get("log"));
        return out;
    }

    /** AWS Lambda entry point. */
    public void handle(final InputStream input, final OutputStream output) throws IOException {
        final String root = System.getenv().getOrDefault("LAMBDA_TASK_ROOT", ".");
        init(root.endsWith("/") ? root : root + "/");
        final JsonObject in = GSON.fromJson(new InputStreamReader(input, StandardCharsets.UTF_8), JsonObject.class);
        output.write(GSON.toJson(run(in)).getBytes(StandardCharsets.UTF_8));
    }

    public static void main(final String[] args) throws IOException {
        if (args.length != 3) {
            System.err.println("usage: PodRunner <assets dir containing res/> <in.json> <out.json>");
            System.exit(2);
        }
        init(args[0].endsWith("/") ? args[0] : args[0] + "/");
        final JsonElement in = GSON.fromJson(Files.readString(Path.of(args[1])), JsonElement.class);
        Files.writeString(Path.of(args[2]), GSON.toJson(run(in.getAsJsonObject())));
        System.exit(0); // Forge leaves non-daemon threads behind
    }
}
