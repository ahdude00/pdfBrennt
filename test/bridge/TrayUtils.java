package tr.com.havelsan.uyap.system.editor.utils.tray;

import java.io.ByteArrayInputStream;
import java.io.OutputStream;

/** Stands in for UYAP Editör's converter. A document that starts with "PK34H" never ends. */
public class TrayUtils {
  public static TrayUtils getInstance() {
    return new TrayUtils();
  }

  public void udfToPdf(OutputStream output, ByteArrayInputStream input) throws Exception {
    input.skip(4);
    while (input.read() == 'H') {
      input.reset();
      input.skip(4);
      try {
        Thread.sleep(50);
      } catch (InterruptedException ignored) {
        // As a converter that does not stop when it is asked to.
      }
    }
    output.write("%PDF-test".getBytes("US-ASCII"));
  }
}
