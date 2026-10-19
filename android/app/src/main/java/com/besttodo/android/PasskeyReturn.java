package com.besttodo.android;

import java.io.UnsupportedEncodingException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;

/**
 * パスキーのページ（バックエンドが配信）からアプリに戻るリンク
 * com.besttodo.android://passkey?passkey_state=...&passkey_code=... を、画面に渡す JSON にする。
 * ログインコードは画面だけが持つ PKCE の verifier が無いと使えないため、ここでは中身を検証しない。
 */
final class PasskeyReturn {
    static final String SCHEME = "com.besttodo.android";
    static final String HOST = "passkey";
    private static final String[] KEYS = {"passkey_state", "passkey_code", "passkey_result", "passkey_error"};

    private PasskeyReturn() {
    }

    /** パスキーの戻りリンクでなければ null。 */
    static String toJson(String link) {
        if (link == null) return null;
        URI uri;
        try {
            uri = new URI(link);
        } catch (URISyntaxException e) {
            return null;
        }
        if (!SCHEME.equals(uri.getScheme()) || !HOST.equals(uri.getHost())) return null;
        String[] values = new String[KEYS.length];
        String query = uri.getRawQuery();
        if (query != null) {
            for (String pair : query.split("&")) {
                int eq = pair.indexOf('=');
                String key = decode(eq < 0 ? pair : pair.substring(0, eq));
                String value = eq < 0 ? "" : decode(pair.substring(eq + 1));
                for (int i = 0; i < KEYS.length; i++) {
                    if (KEYS[i].equals(key) && value != null) values[i] = value;
                }
            }
        }
        if (values[0] == null) return null;
        StringBuilder json = new StringBuilder("{");
        for (int i = 0; i < KEYS.length; i++) {
            if (i > 0) json.append(',');
            json.append('"').append(KEYS[i]).append("\":");
            appendString(json, values[i] == null ? "" : values[i]);
        }
        return json.append('}').toString();
    }

    /** evaluateJavascript にそのまま埋め込めるよう、JSON 文字列として安全な形にする。 */
    private static void appendString(StringBuilder out, String value) {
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

    private static String decode(String value) {
        try {
            return URLDecoder.decode(value, "UTF-8");
        } catch (UnsupportedEncodingException | IllegalArgumentException e) {
            return null;
        }
    }
}
