// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;

/**
 * A separate app sharing only fixed synthetic files, using framework APIs so it can run
 * outside the instrumented process. Its provider rejects reads without a temporary grant.
 */
public final class JourneyShareSender extends Activity {
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String testPackage = getPackageName();
        ArrayList<Uri> streams = new ArrayList<>();
        ClipData clip = null;
        for (String name : new String[]{"Guide.pdf", "Schedule.png", "Archive.zip"}) {
            Uri uri = Uri.parse("content://" + testPackage + ".journeyfiles/" + name);
            streams.add(uri);
            if (clip == null) clip = ClipData.newUri(getContentResolver(), name, uri);
            else clip.addItem(new ClipData.Item(uri));
        }
        Intent share = new Intent(Intent.ACTION_SEND_MULTIPLE)
                .setPackage(testPackage.substring(0, testPackage.length() - ".test".length()))
                .setType("*/*")
                .putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        share.setClipData(clip);
        startActivity(share);
        finish();
    }

    public static final class Files extends ContentProvider {
        @Override public boolean onCreate() { return true; }

        @Override public String getType(Uri uri) {
            switch (uri.getPath()) {
                case "/Guide.pdf": return "application/pdf";
                case "/Schedule.png": return "image/png";
                case "/Archive.zip": return "application/zip";
                default: throw new IllegalArgumentException();
            }
        }

        @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
            MatrixCursor cursor = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME});
            cursor.addRow(new Object[]{uri.getLastPathSegment()});
            return cursor;
        }

        @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
            if (!mode.equals("r")) throw new FileNotFoundException();
            String type = getType(uri);
            File file = new File(getContext().getCacheDir(), uri.getLastPathSegment());
            Paint ink = new Paint();
            ink.setTextSize(30);
            try (FileOutputStream out = new FileOutputStream(file)) {
                if (type.equals("application/pdf")) {
                    PdfDocument pdf = new PdfDocument();
                    try {
                        PdfDocument.Page page = pdf.startPage(new PdfDocument.PageInfo.Builder(600, 800, 1).create());
                        page.getCanvas().drawText("Willowglassworkshop opens at noon", 40, 80, ink);
                        pdf.finishPage(page);
                        pdf.writeTo(out);
                    } finally {
                        pdf.close();
                    }
                } else if (type.equals("image/png")) {
                    Bitmap image = Bitmap.createBitmap(600, 200, Bitmap.Config.ARGB_8888);
                    image.eraseColor(Color.WHITE);
                    new Canvas(image).drawText("Studio doors open at noon", 30, 100, ink);
                    image.compress(Bitmap.CompressFormat.PNG, 100, out);
                } else {
                    throw new FileNotFoundException();
                }
            } catch (IOException error) {
                throw new FileNotFoundException(error.getMessage());
            }
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        }

        @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
        @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
        @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    }
}
