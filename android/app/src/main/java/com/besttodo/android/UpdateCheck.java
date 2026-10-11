package com.besttodo.android;

/** Android に依存しない更新判定。単体テストから直接呼べるようにしている。 */
final class UpdateCheck {
    static final String RELEASES_URL = "https://github.com/sanbungi/best-todo/releases";

    private UpdateCheck() {}

    /**
     * /releases/latest のリダイレクト先（.../releases/tag/v1.2.3）からバージョンを取り出す。
     * API と違いレート制限がなく、プレリリースは latest に含まれない。
     */
    static String versionFromLocation(String location) {
        if (location == null) return null;
        int index = location.lastIndexOf("/releases/tag/");
        if (index < 0) return null;
        String tag = location.substring(index + "/releases/tag/".length());
        if (tag.startsWith("v")) tag = tag.substring(1);
        return tag.matches("\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?") ? tag : null;
    }

    /** semver の大小比較。プレリリース（1.0.0-beta.1）は同じ番号の正式版より古い。 */
    static boolean isNewer(String candidate, String current) {
        String[] a = candidate.split("-", 2);
        String[] b = current.split("-", 2);
        String[] x = a[0].split("\\.");
        String[] y = b[0].split("\\.");
        for (int i = 0; i < 3; i++) {
            int diff = Integer.compare(Integer.parseInt(x[i]), Integer.parseInt(y[i]));
            if (diff != 0) return diff > 0;
        }
        if (a.length == 1) return b.length == 2;
        if (b.length == 1) return false;
        return comparePrerelease(a[1], b[1]) > 0;
    }

    private static int comparePrerelease(String a, String b) {
        String[] x = a.split("\\.");
        String[] y = b.split("\\.");
        for (int i = 0; i < Math.min(x.length, y.length); i++) {
            boolean xNum = x[i].matches("\\d+");
            boolean yNum = y[i].matches("\\d+");
            int diff;
            if (xNum && yNum) diff = Integer.compare(Integer.parseInt(x[i]), Integer.parseInt(y[i]));
            else if (xNum != yNum) diff = xNum ? -1 : 1;
            else diff = x[i].compareTo(y[i]);
            if (diff != 0) return diff;
        }
        return Integer.compare(x.length, y.length);
    }
}
