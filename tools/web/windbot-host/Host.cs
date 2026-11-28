using System.Data;
using System.Buffers.Binary;
using System.Text.Json;
using WindBot.Game;
using WindBot.Game.AI;
using YGOSharp.Network;
using YGOSharp.Network.Enums;

namespace Fight.WebCpu
{
    public static class Host
    {
        public static int Main()
        {
            // Scripted executors retain their own turn/chain memory. Their
            // normal diagnostic console output must not enter the JSON pipe.
            TextWriter output = Console.Out;
            Console.SetOut(Console.Error);
            GameBehavior behavior = null;
            GameClient game = null;
            byte[] selectHint = null;
            for (string line; (line = Console.ReadLine()) != null;)
            {
                try
                {
                    using JsonDocument input = JsonDocument.Parse(line);
                    JsonElement request = input.RootElement;
                    string command = request.GetProperty("command").GetString();
                    if (command == "init")
                    {
                        WindBot.Program.Rand = new Random(request.GetProperty("seed").GetInt32());
                        WindBot.Program.ResourceRoot = request.GetProperty("client_root").GetString();
                        YGOSharp.OCGWrapper.NamedCardsManager.Load(request.GetProperty("cards"));
                        DecksManager.Init();
                        string executor = request.GetProperty("executor").GetString();
                        if (!DecksManager.HasDeck(executor))
                            throw new InvalidOperationException("Unknown native WindBot executor: " + executor);
                        game = new GameClient(new WindBot.WindBotInfo
                        {
                            Name = "Computer", Deck = executor,
                            DeckFile = request.GetProperty("deck_path").GetString(),
                            Dialog = "default", Chat = false, Debug = false
                        });
                        behavior = new GameBehavior(game);
                        selectHint = null;
                        if (behavior.Deck == null)
                            throw new InvalidOperationException("Native computer deck could not be loaded.");
                    }
                    else if (command != "feed")
                        throw new InvalidOperationException("Unknown CPU host command.");
                    if (behavior == null) throw new InvalidOperationException("CPU host has not been initialized.");
                    game.Connection.Sent.Clear();
                    if (request.TryGetProperty("packets", out JsonElement packets))
                        foreach (JsonElement packet in packets.EnumerateArray())
                        {
                            byte[] native = Convert.FromBase64String(packet.GetString());
                            if (native.Length == 7 && native[0] == 2 && native[1] == 3)
                                selectHint = native;
                            FeedPacket(behavior, game, native, selectHint);
                            if (ConsumesSelectHint(native[0])) selectHint = null;
                        }
                    string[] replies = game.Connection.Sent
                        .Where(bytes => bytes.Length > 0 && bytes[0] == (byte)CtosMessage.Response)
                        .Select(bytes => Convert.ToBase64String(bytes.Skip(1).ToArray())).ToArray();
                    bool surrendered = game.Connection.Sent.Any(bytes => bytes.Length > 0 && bytes[0] == (byte)CtosMessage.Surrender);
                    output.WriteLine(JsonSerializer.Serialize(new { ok = true, responses = replies, surrendered }));
                }
                catch (Exception error)
                {
                    output.WriteLine(JsonSerializer.Serialize(new { ok = false, error = error.GetType().Name + ": " + error.Message }));
                }
                output.Flush();
            }
            return 0;
        }

        // Mirror the pinned GameBehavior's _select_hint resets. Yes/no,
        // options and iterative selection retain it; a phase change clears it.
        private static bool ConsumesSelectHint(byte kind) => kind is 15 or 18 or 20 or 23 or 24 or 41;

        private static void FeedSingle(GameBehavior behavior, byte[] native)
        {
            using var stream = new MemoryStream();
            stream.WriteByte((byte)StocMessage.GameMsg);
            stream.Write(native);
            stream.Position = 0;
            behavior.OnPacket(new BinaryReader(stream));
        }

        private static uint PhysicalZone(uint bit)
        {
            foreach ((int first, int second) in new[] { (5, 22), (6, 21) })
            {
                uint pair = (1U << first) | (1U << second);
                if ((bit & pair) != 0) bit |= pair;
            }
            return bit;
        }

        private static void FeedPacket(GameBehavior behavior, GameClient game, byte[] native, byte[] selectHint)
        {
            if (native.Length == 7 && (native[0] == 18 || native[0] == 24) && native[2] == 0
                && (BinaryPrimitives.ReadUInt32LittleEndian(native.AsSpan(3, 4)) & 0xff7fff7fU) == 0xff7fff7fU)
            {
                // No selectable zone remains in this optional prompt. Keep
                // the original handler's hint/place consumption, then return
                // the only response permitted by the core: location zero.
                int start = game.Connection.Sent.Count;
                FeedSingle(behavior, native);
                if (game.Connection.Sent.Skip(start).Any(bytes => bytes.Length > 0 && bytes[0] == (byte)CtosMessage.Surrender))
                    return;
                for (int index = game.Connection.Sent.Count - 1; index >= start; index--)
                    if (game.Connection.Sent[index].Length > 0 && game.Connection.Sent[index][0] == (byte)CtosMessage.Response)
                        game.Connection.Sent.RemoveAt(index);
                game.Connection.Sent.Add(new byte[] { (byte)CtosMessage.Response, native[1], 0, 0 });
                return;
            }
            if (native.Length != 7 || (native[0] != 18 && native[0] != 24) || native[2] <= 1)
            {
                FeedSingle(behavior, native);
                return;
            }
            // The pinned GameBehavior handles one placement per reply and
            // ignores count. Ask that same executor once for each required
            // physical zone, retaining its preferences, hint and RNG history.
            // Python validates the assembled reply against the original core
            // prompt before any native response is submitted.
            int count = native[2];
            if (count * 3 > 64)
                throw new InvalidOperationException("Native zone response exceeds the 64-byte core buffer.");
            uint unavailable = BinaryPrimitives.ReadUInt32LittleEndian(native.AsSpan(3, 4));
            byte[] combined = new byte[1 + count * 3];
            combined[0] = (byte)CtosMessage.Response;
            for (int index = 0; index < count; index++)
            {
                if (index > 0 && selectHint != null) FeedSingle(behavior, selectHint);
                byte[] single = (byte[])native.Clone();
                single[2] = 1;
                BinaryPrimitives.WriteUInt32LittleEndian(single.AsSpan(3, 4), unavailable);
                int start = game.Connection.Sent.Count;
                FeedSingle(behavior, single);
                if (game.Connection.Sent.Skip(start).Any(bytes => bytes.Length > 0 && bytes[0] == (byte)CtosMessage.Surrender))
                    return;
                byte[][] replies = game.Connection.Sent.Skip(start)
                    .Where(bytes => bytes.Length > 0 && bytes[0] == (byte)CtosMessage.Response).ToArray();
                if (replies.Length != 1 || replies[0].Length != 4)
                    throw new InvalidOperationException("Native executor did not return exactly one zone.");
                byte[] reply = replies[0];
                int player = reply[1], location = reply[2], sequence = reply[3];
                if (player > 1 || (location != 4 && location != 8) || sequence > (location == 4 ? 6 : 7))
                    throw new InvalidOperationException("Native executor returned an invalid zone GPS.");
                uint bit = 1U << (sequence + (player == native[1] ? 0 : 16) + (location == 4 ? 0 : 8));
                if ((unavailable & bit) != 0)
                    throw new InvalidOperationException("Native executor selected an unavailable physical zone.");
                unavailable |= PhysicalZone(bit);
                Buffer.BlockCopy(reply, 1, combined, 1 + index * 3, 3);
                game.Connection.Sent.Remove(reply);
            }
            game.Connection.Sent.Add(combined);
        }
    }
}

// Only platform/resource transport is adapted. GameAI, GameBehavior and every
// deck-specific executor are compiled from the verified MDPro3 archive.
namespace WindBot
{
    public static class Program
    {
        internal static Random Rand;
        public static string ResourceRoot;
        public static FileStream ReadFile(string directory, string filename, string extension)
        {
            string direct = filename;
            string path = File.Exists(direct) ? direct : Path.Combine(ResourceRoot, "Data", "Windbot", directory, filename + "." + extension);
            if (!File.Exists(path)) path = Path.Combine(ResourceRoot, "Deck", filename + "." + extension);
            return File.OpenRead(path);
        }
    }
}

namespace WindBot.Game
{
    public class GameClient
    {
        public YGOClient Connection { get; private set; } = new YGOClient();
        public string Username, Deck, DeckFile, Dialog;
        public int Hand;
        public bool Debug, _chat;
        public GameClient(WindBot.WindBotInfo info)
        {
            Username = info.Name; Deck = info.Deck; DeckFile = info.DeckFile;
            Dialog = info.Dialog; Hand = info.Hand; Debug = info.Debug; _chat = info.Chat;
        }
        public void Chat(string text) { }
        public void Surrender() => Connection.Send(CtosMessage.Surrender);
    }
}

namespace YGOSharp.Network
{
    public class YGOClient
    {
        public readonly List<byte[]> Sent = new List<byte[]>();
        public bool IsConnected { get; private set; } = true;
        public void Close() => IsConnected = false;
        public void Send(BinaryWriter writer) => Sent.Add(((MemoryStream)writer.BaseStream).ToArray());
        public void Send(CtosMessage message) => Sent.Add(new byte[] { (byte)message });
        public void Send(CtosMessage message, int value)
        {
            using var stream = new MemoryStream();
            using var writer = new BinaryWriter(stream);
            writer.Write((byte)message); writer.Write(value); Send(writer);
        }
    }
}

namespace YGOSharp.OCGWrapper
{
    public static class NamedCardsManager
    {
        private static Dictionary<int, NamedCard> cards;
        public static void Load(JsonElement rows)
        {
            cards = new Dictionary<int, NamedCard>();
            var table = new DataTable();
            for (int column = 0; column < 12; column++)
                table.Columns.Add("c" + column, column >= 10 ? typeof(string) : column == 3 ? typeof(long) : typeof(int));
            foreach (JsonElement source in rows.EnumerateArray())
            {
                object[] values = source.EnumerateArray().Select((value, column) => column >= 10
                    ? (object)(value.GetString() ?? "") : column == 3 ? (object)value.GetInt64() : value.GetInt32()).ToArray();
                table.Rows.Add(values);
            }
            using DataTableReader reader = table.CreateDataReader();
            while (reader.Read()) { var card = new NamedCard(reader); cards[card.Id] = card; }
        }
        internal static NamedCard GetCard(int id) => cards.TryGetValue(id, out NamedCard card) ? card : null;
        internal static IList<NamedCard> GetAllCards() => cards.Values.ToList();
    }
    public static class CardsManager
    {
        internal static Card GetCard(int id) => NamedCardsManager.GetCard(id);
    }
}
