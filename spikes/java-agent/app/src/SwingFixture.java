// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: a small Swing app with the controls legacy business apps are built from. Java 8 source.
// It prints nothing, so a test can check that nothing the agent touched (such as the secret) reaches its output.

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.FlowLayout;
import java.awt.GridLayout;
import java.awt.event.ActionEvent;
import java.awt.event.ActionListener;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JDialog;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JPasswordField;
import javax.swing.JScrollPane;
import javax.swing.JTable;
import javax.swing.JTextField;
import javax.swing.JTree;
import javax.swing.ListSelectionModel;
import javax.swing.SwingUtilities;
import javax.swing.event.ListSelectionEvent;
import javax.swing.event.ListSelectionListener;
import javax.swing.event.TreeSelectionEvent;
import javax.swing.event.TreeSelectionListener;
import javax.swing.table.DefaultTableCellRenderer;
import javax.swing.table.DefaultTableModel;
import javax.swing.tree.DefaultMutableTreeNode;

public final class SwingFixture {
  private SwingFixture() {}

  public static void main(String[] args) {
    SwingUtilities.invokeLater(
        new Runnable() {
          public void run() {
            build();
          }
        });
  }

  private static void build() {
    final JFrame frame = new JFrame("Ottie Swing Fixture");
    frame.setName("main");
    frame.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);

    // ---- form
    JPanel form = new JPanel(new GridLayout(0, 2, 6, 6));
    form.setBorder(BorderFactory.createTitledBorder("Invoice"));
    final JTextField invoice = field(form, "Invoice number", "invoiceNumber", new JTextField(12));
    final JTextField amount = field(form, "Amount", "amount", new JTextField(12));
    field(form, "API secret", "apiSecret", new JPasswordField(12));

    final JLabel status = new JLabel("Ready");
    status.setName("status");
    final JLabel selection = new JLabel("Nothing selected");
    selection.setName("selection");

    JButton submit = new JButton("Submit Invoice");
    submit.setName("submit");
    submit.addActionListener(
        new ActionListener() {
          public void actionPerformed(ActionEvent e) {
            status.setText("Submitted " + invoice.getText() + " for " + amount.getText());
          }
        });

    JButton confirm = new JButton("Confirm…");
    confirm.setName("confirm");
    confirm.addActionListener(
        new ActionListener() {
          public void actionPerformed(ActionEvent e) {
            final JDialog dialog = new JDialog(frame, "Confirm submission", true);
            dialog.setName("confirmDialog");
            JPanel p = new JPanel(new FlowLayout());
            p.add(new JLabel("Submit the batch?"));
            JButton ok = new JButton("OK");
            ok.setName("ok");
            ok.addActionListener(
                new ActionListener() {
                  public void actionPerformed(ActionEvent e) {
                    status.setText("Confirmed");
                    dialog.dispose();
                  }
                });
            p.add(ok);
            dialog.getContentPane().add(p);
            dialog.pack();
            dialog.setLocationRelativeTo(frame);
            dialog.setVisible(true); // blocks here, inside a nested event loop, until OK
          }
        });

    JPanel buttons = new JPanel(new FlowLayout(FlowLayout.LEFT));
    buttons.add(submit);
    buttons.add(confirm);
    buttons.add(status);
    buttons.add(selection);

    // ---- table with a custom-rendered column
    DefaultTableModel model =
        new DefaultTableModel(
            new Object[][] {
              {"INV-1", "ACME Corp", "paid"},
              {"INV-2", "Globex", "open"},
              {"INV-3", "Initech", "overdue"},
            },
            new Object[] {"Invoice", "Customer", "Status"}) {
          @Override
          public boolean isCellEditable(int row, int column) {
            return false;
          }
        };
    final JTable table = new JTable(model);
    table.setName("invoices");
    table.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
    table.getColumnModel().getColumn(2).setCellRenderer(new StatusRenderer());
    table.getSelectionModel()
        .addListSelectionListener(
            new ListSelectionListener() {
              public void valueChanged(ListSelectionEvent e) {
                int row = table.getSelectedRow();
                if (!e.getValueIsAdjusting() && row >= 0) {
                  selection.setText("Selected " + table.getValueAt(row, 0));
                }
              }
            });

    // ---- tree, with one branch collapsed
    DefaultMutableTreeNode root = new DefaultMutableTreeNode("Accounts");
    DefaultMutableTreeNode receivable = new DefaultMutableTreeNode("Receivable");
    receivable.add(new DefaultMutableTreeNode("ACME Corp"));
    receivable.add(new DefaultMutableTreeNode("Globex"));
    DefaultMutableTreeNode payable = new DefaultMutableTreeNode("Payable");
    payable.add(new DefaultMutableTreeNode("Initech"));
    root.add(receivable);
    root.add(payable);
    final JTree tree = new JTree(root);
    tree.setName("accounts");
    tree.addTreeSelectionListener(
        new TreeSelectionListener() {
          public void valueChanged(TreeSelectionEvent e) {
            Object node = e.getPath().getLastPathComponent();
            selection.setText("Selected node " + node);
          }
        });

    JPanel data = new JPanel(new GridLayout(1, 2, 6, 6));
    data.add(new JScrollPane(table));
    data.add(new JScrollPane(tree));

    JPanel content = new JPanel(new BorderLayout(6, 6));
    content.setBorder(BorderFactory.createEmptyBorder(8, 8, 8, 8));
    content.add(form, BorderLayout.NORTH);
    content.add(buttons, BorderLayout.CENTER);
    content.add(data, BorderLayout.SOUTH);
    frame.setContentPane(content);
    frame.setSize(820, 560);
    frame.setLocation(40, 40);
    frame.setVisible(true);
  }

  private static <T extends JTextField> T field(JPanel form, String label, String name, T field) {
    JLabel l = new JLabel(label);
    l.setLabelFor(field); // gives the field its accessible name
    field.setName(name);
    form.add(l);
    form.add(field);
    return field;
  }

  /** A custom renderer, as legacy apps use for status columns: the cell's accessible name comes from it. */
  private static final class StatusRenderer extends DefaultTableCellRenderer {
    @Override
    public Component getTableCellRendererComponent(
        JTable table, Object value, boolean selected, boolean focused, int row, int column) {
      JLabel l = (JLabel) super.getTableCellRendererComponent(table, value, selected, focused, row, column);
      String s = String.valueOf(value);
      l.setText("● " + s.toUpperCase(java.util.Locale.ROOT));
      if (!selected) l.setForeground("overdue".equals(s) ? Color.RED : "paid".equals(s) ? new Color(0, 128, 0) : Color.DARK_GRAY);
      return l;
    }
  }
}
