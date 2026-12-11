package forge.arc;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.common.eventbus.Subscribe;
import forge.GuiDesktop;
import forge.ai.LobbyPlayerAi;
import forge.deck.Deck;
import forge.deck.DeckSection;
import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.zone.ZoneType;
import forge.util.MyRandom;
import forge.view.TimeLimitedCodeBlock;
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
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.TimeUnit;

/**
 * Plays a pod's single-elimination bracket in Forge: 4 quarterfinals, 2 semifinals and a final, one game each, Forge's
 * AI on both sides. Lives in {@code forge.arc}, next to the mimimagic fork's own self-play bridge.
 *
 * <p>Input: {@code {seed, set, players: [{name, cards: {name: count}}], quarterfinals: [[i, j] x4]}}. Output:
 * {@code {rounds: [{name, games: [{a, b, winner, log, hands}]}], champion}}, where a, b and winner are player indexes,
 * the log is Forge's game log with the two players called "a" and "b", and hands holds both players' hands at the start
 * of each turn's first main phase (after the draw): {@code [{turn, a: [names], b: [names]}]}.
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
        if (in.has("match")) {
            // One game of the bracket (round r, match i), so the caller can report progress between games.
            final JsonObject m = in.getAsJsonObject("match");
            final int r = m.get("round").getAsInt();
            final int i = m.get("index").getAsInt();
            return play(seed * 1000 + r * 100 + i * 10, set, players, m.get("a").getAsInt(), m.get("b").getAsInt(),
                    ROUNDS[r] + " " + (i + 1));
        }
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
            result = playOne(g);
            System.err.println(label + " search decisions so far: " + forge.ai.simulation.FlatMonteCarloStats.getDecisionPoints(0));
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
        out.add("hands", result.get("hands"));
        out.add("boards", result.get("boards"));
        return out;
    }

    /** Records both hands after each draw (first main phase), and both boards at the start and end of each turn. */
    public static final class HandWatcher {
        private final Game game;
        final JsonArray hands = new JsonArray();

        HandWatcher(final Game game) {
            this.game = game;
        }

        final JsonArray boards = new JsonArray();
        private String lastBoard = "";

        /**
         * Both battlefields: at the upkeep (after untapping) as the turn's start, and at cleanup (after the end step)
         * as its end. Identical permanents are grouped with a count.
         */
        void board(final String when) {
            final int turn = game.getPhaseHandler().getTurn();
            final String key = turn + when;
            if (key.equals(lastBoard)) {
                return;
            }
            lastBoard = key;
            final JsonObject b = new JsonObject();
            b.addProperty("turn", turn);
            b.addProperty("when", when);
            for (final Player p : game.getRegisteredPlayers()) { // getPlayers() drops a player who has lost
                final Map<String, JsonObject> grouped = new java.util.LinkedHashMap<>();
                final List<Card> cards = new ArrayList<>(p.getCardsIn(ZoneType.Battlefield));
                // Lands first, then the rest in play order.
                cards.sort(java.util.Comparator.comparing((Card c) -> !c.isLand()));
                for (final Card c : cards) {
                    final JsonObject o = new JsonObject();
                    o.addProperty("n", c.getName());
                    if (c.isTapped()) {
                        o.addProperty("t", true);
                    }
                    if (c.isCreature()) {
                        o.addProperty("pt", c.getNetPower() + "/" + c.getNetToughness());
                    }
                    if (c.isToken()) {
                        o.addProperty("tok", true);
                    }
                    final StringBuilder counters = new StringBuilder();
                    for (final var e : c.getCounters().entrySet()) {
                        counters.append(counters.length() > 0 ? ", " : "").append(e.getElement().getName())
                                .append(e.getCount() > 1 ? " ×" + e.getCount() : "");
                    }
                    if (counters.length() > 0) {
                        o.addProperty("c", counters.toString());
                    }
                    final String k = o.toString();
                    final JsonObject seen = grouped.get(k);
                    if (seen == null) {
                        o.addProperty("x", 1);
                        grouped.put(k, o);
                    } else {
                        seen.addProperty("x", seen.get("x").getAsInt() + 1);
                    }
                }
                final JsonArray list = new JsonArray();
                grouped.values().forEach(list::add);
                b.add(p.getName(), list);
            }
            boards.add(b);
        }

        @Subscribe
        public void onPhase(final GameEventTurnPhase e) {
            if (e.phase() == PhaseType.UPKEEP) {
                board("start");
                return;
            }
            if (e.phase() == PhaseType.CLEANUP) {
                board("end");
                return;
            }
            if (e.phase() != PhaseType.MAIN1) {
                return;
            }
            final JsonObject h = new JsonObject();
            h.addProperty("turn", game.getPhaseHandler().getTurn());
            for (final Player p : game.getPlayers()) {
                final JsonArray cards = new JsonArray();
                for (final Card c : p.getCardsIn(ZoneType.Hand)) {
                    cards.add(c.getName());
                }
                h.add(p.getName(), cards);
            }
            hands.add(h);
        }
    }

    /** One game between seats "a" and "b", Forge AI on both sides: SelfPlay's setup plus a hand watcher. */
    static JsonObject playOne(final JsonObject in) {
        final JsonObject out = new JsonObject();
        MyRandom.setRandom(new Random(in.get("seed").getAsLong()));
        final List<RegisteredPlayer> players = new ArrayList<>();
        for (final String seat : List.of("a", "b")) {
            final JsonObject d = in.getAsJsonObject(seat);
            final Deck deck = new Deck(d.get("name").getAsString());
            for (final Map.Entry<String, JsonElement> e : d.getAsJsonObject("cards").entrySet()) {
                deck.getOrCreate(DeckSection.Main).add(e.getKey(), in.get("set").getAsString(), e.getValue().getAsInt());
            }
            players.add(new RegisteredPlayer(deck).setPlayer(new LobbyPlayerAi(seat, null)));
        }
        final GameRules rules = new GameRules(GameType.Draft);
        rules.setGamesPerMatch(1);
        final Match match = new Match(rules, players, "draft advisor pod");
        final Game game = match.createGame();
        game.setNoGUIUser();
        // The mimimagic fork's flat Monte Carlo search (with arc-mtg-ai's block search), as Forge's own matches enable it
        // through the MATCH_AI_FLAT_MONTE_CARLO preference. Matches built directly, like this one, have it off.
        // Default like Forge desktop (HostedMatch): the search on, at maximum strength. FLAT_MC=on|lite|off: standard
        // strength, the phone settings, or no search.
        final String mc = System.getenv().getOrDefault("FLAT_MC", "max");
        game.AI_FLAT_MONTE_CARLO = !"off".equals(mc);
        game.AI_FLAT_MONTE_CARLO_MAX = "max".equals(mc);
        game.AI_FLAT_MONTE_CARLO_LITE = "lite".equals(mc);
        game.AI_TIMEOUT = FModel.getPreferences().getPrefInt(forge.localinstance.properties.ForgePreferences.FPref.MATCH_AI_TIMEOUT);
        final HandWatcher watcher = new HandWatcher(game);
        game.subscribeToEvents(watcher);
        try {
            TimeLimitedCodeBlock.runWithTimeout(() -> match.startGame(game), 180, TimeUnit.SECONDS);
        } catch (final Exception e) {
            out.addProperty("error", e.toString());
        }
        watcher.board("end"); // the board when the game ended, usually mid-turn
        if (game.getOutcome() != null && !game.getOutcome().isDraw() && game.getOutcome().getWinningLobbyPlayer() != null) {
            out.addProperty("winner", game.getOutcome().getWinningLobbyPlayer().getName());
        }
        final JsonArray log = new JsonArray();
        for (final GameLogEntry e : game.getGameLog().getAllEntries()) {
            if (e.type() != GameLogEntryType.PHASE) {
                log.add(e.type().getCaption() + ": " + e.message());
            }
        }
        out.add("log", log);
        out.add("hands", watcher.hands);
        out.add("boards", watcher.boards);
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
