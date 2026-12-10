using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Compass.Api.Ai;

/// <summary>
/// Reads the <c>summary</c> out of the model's JSON document while the document is still being
/// written, so the prose can be passed on as it arrives (ADR 0012). The document opens with the
/// summary; until it is whole the document is not valid JSON, so this decodes the string itself.
/// </summary>
public sealed partial class SummaryReader
{
    private readonly StringBuilder _document = new();
    private int _at = -1;
    private bool _done;

    /// <summary>The whole document so far.</summary>
    public string Document => _document.ToString();

    /// <summary>Takes the next piece of the document and returns the summary text it completes, if any.</summary>
    public string Read(string piece)
    {
        _document.Append(piece);
        if (_done) return "";

        if (_at < 0)
        {
            var opening = Opening().Match(Document);
            if (!opening.Success) return "";
            _at = opening.Length;
        }

        var text = new StringBuilder();
        while (_at < _document.Length)
        {
            var c = _document[_at];
            if (c == '"')
            {
                _done = true;
                break;
            }
            if (c != '\\')
            {
                // A high surrogate waits for its pair, so a piece never ends inside a character.
                if (char.IsHighSurrogate(c) && _at + 1 >= _document.Length) break;
                text.Append(c);
                _at++;
                continue;
            }
            if (_at + 1 >= _document.Length) break;
            var escaped = _document[_at + 1];
            if (escaped == 'u')
            {
                // Two escapes for a character outside the BMP: both or neither.
                if (!TryHex(_at + 2, out var unit)) break;
                if (char.IsHighSurrogate(unit))
                {
                    if (_at + 12 > _document.Length) break;
                    if (_document[_at + 6] == '\\' && _document[_at + 7] == 'u' && TryHex(_at + 8, out var low))
                    {
                        text.Append(unit).Append(low);
                        _at += 12;
                        continue;
                    }
                }
                text.Append(unit);
                _at += 6;
                continue;
            }
            text.Append(escaped switch
            {
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'b' => '\b',
                'f' => '\f',
                _ => escaped,
            });
            _at += 2;
        }
        return text.ToString();
    }

    private bool TryHex(int from, out char unit)
    {
        unit = '\0';
        if (from + 4 > _document.Length) return false;
        if (!ushort.TryParse(_document.ToString(from, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var code)) return false;
        unit = (char)code;
        return true;
    }

    [GeneratedRegex(@"^\s*\{\s*""summary""\s*:\s*""")]
    private static partial Regex Opening();
}
