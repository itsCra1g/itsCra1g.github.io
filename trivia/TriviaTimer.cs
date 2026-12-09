// Trivia Timer for Streamer.bot, free from itsCRA1G (itscra1g.github.io/trivia)
// Started by the Trivia action: gives a hint, then reveals the answer if nobody gets it.
using System;
using System.Text;

public class CPHInline
{
    // ===== Change these to suit your stream =====

    private const int HintAfterSeconds = 15;
    private const int TimeUpAfterSeconds = 30;
    private const string HintLine = "Hint: {hint}";
    private const string TimeUpLine = "Time's up! The answer was {answer}.";

    // Post in YouTube chat too (needs Streamer.bot connected to YouTube; does nothing if it isn't).
    private const bool PostToYouTube = true;

    // ===== Nothing to change below here =====

    public bool Execute()
    {
        string id = CPH.GetGlobalVar<string>("trivia_id", false);
        if (!CPH.GetGlobalVar<bool>("trivia_open", false)) return true;

        CPH.Wait(HintAfterSeconds * 1000);
        if (!StillOpen(id)) return true;
        Say(HintLine.Replace("{hint}", Hint(CPH.GetGlobalVar<string>("trivia_answer", false) ?? "")));

        CPH.Wait(Math.Max(1, TimeUpAfterSeconds - HintAfterSeconds) * 1000);
        if (!StillOpen(id)) return true;
        CPH.SetGlobalVar("trivia_open", false, false);
        Say(TimeUpLine.Replace("{answer}", CPH.GetGlobalVar<string>("trivia_answer", false) ?? ""));
        return true;
    }

    private bool StillOpen(string id)
    {
        return CPH.GetGlobalVar<bool>("trivia_open", false) && CPH.GetGlobalVar<string>("trivia_id", false) == id;
    }

    // "Canberra" -> "C _ _ _ _ _ _ _", keeping spaces and numbers' first digit.
    private static string Hint(string answer)
    {
        var sb = new StringBuilder();
        bool first = true;
        foreach (char c in answer)
        {
            if (c == ' ') { sb.Append("   "); first = true; continue; }
            if (sb.Length > 0 && sb[sb.Length - 1] != ' ') sb.Append(' ');
            sb.Append(first || !char.IsLetterOrDigit(c) ? c : '_');
            first = false;
        }
        return sb.ToString();
    }

    private void Say(string msg) { CPH.SendMessage(msg); try { CPH.SendKickMessage(msg); } catch (Exception) { } YouTubeSay(msg); }

    // Streamer.bot has renamed its YouTube send method between versions, so find whichever one this install has.
    private void YouTubeSay(string msg)
    {
        if (!PostToYouTube) return;
        try
        {
            foreach (string name in new[] { "SendYouTubeMessageToLatestMonitored", "SendYouTubeMessage" })
                foreach (var m in CPH.GetType().GetMethods())
                {
                    if (m.Name != name) continue;
                    var ps = m.GetParameters();
                    if (ps.Length == 0 || ps[0].ParameterType != typeof(string)) continue;
                    if (ps.Length > 1 && ps[1].ParameterType == typeof(string)) continue;   // the version that needs a broadcast ID
                    var call = new object[ps.Length];
                    call[0] = msg;
                    for (int i = 1; i < ps.Length; i++) call[i] = ps[i].HasDefaultValue ? ps[i].DefaultValue : (ps[i].ParameterType == typeof(bool) ? (object)true : null);
                    m.Invoke(CPH, call);
                    return;
                }
        }
        catch (Exception) { }
    }
}
