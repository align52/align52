// three-line test of java.awt.Desktop.browse
public class T { public static void main(String[] a) { try {
  System.out.println("headless=" + java.awt.GraphicsEnvironment.isHeadless() + " desktopSupported=" + java.awt.Desktop.isDesktopSupported());
  java.awt.Desktop.getDesktop().browse(new java.net.URI("https://example.com/a52?x=1&y=2")); System.out.println("Desktop.browse returned");
} catch (Throwable e) { System.out.println("Desktop.browse threw: " + e); } } }
