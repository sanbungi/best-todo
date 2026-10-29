package com.besttodo.android;

/** evaluateJavascript に埋め込む JSON 文字列を作る小さなユーティリティ。 */
final class Json {
    private Json() {
    }

    /** evaluateJavascript にそのまま埋め込めるよう、JSON 文字列として安全な形にする。 */
    static void appendString(StringBuilder out, String value) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c < 0x20 || c == '<' || c == '>' || c == '&' || c == '\u2028' || c == '\u2029')
                out.append(String.format("\\u%04x", (int) c));
            else out.append(c);
        }
        out.append('"');
    }
}
