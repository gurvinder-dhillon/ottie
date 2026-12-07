// SPDX-License-Identifier: Apache-2.0
// The Swing fixture (PH2-T10): a small app with the controls legacy business apps are built from. Java 8 source.
// It prints nothing, so a test can check that nothing the agent touched (such as the secret) reaches its output.
//
// Mutation modes, for healing tests, are chosen with one argument:
//   --mutation=renamed-labels      visible labels and button texts change
//   --mutation=renamed-components  component names (getName()) change
//   --mutation=moved-fields        the amount field comes before the invoice number

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.FlowLayout;
import java.awt.GridLayout;
import java.awt.event.ActionEvent;
import java.awt.event.ActionListener;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JCheckBox;
import javax.swing.JComboBox;
import javax.swing.JDialog;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JMenu;
import javax.swing.JMenuBar;
import javax.swing.JMenuItem;
import javax.swing.JPanel;
import javax.swing.JPasswordField;
import javax.swing.JScrollPane;
import javax.swing.JTabbedPane;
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

  static String mutation = "none";

  public static void main(String[] args) {
    for (String a : args) {
      if (a.startsWith("--mutation=")) mutation = a.substring("--mutation=".length());
    }
    SwingUtilities.invokeLater(
        new Runnable() {
          public void run() {
            build();
          }
        });
  }

  private static void build() {
    final boolean renamedLabels = "renamed-labels".equals(mutation);
    final boolean renamedComponents = "renamed-components".equals(mutation);
    final boolean movedFields = "moved-fields".equals(mutation);
    final JFrame frame = new JFrame("Ottie Swing Fixture");
    frame.setName("main");
    frame.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);

    // ---- form
    JPanel form = new JPanel(new GridLayout(0, 2, 6, 6));
    form.setBorder(BorderFactory.createTitledBorder("Invoice"));
    final JTextField[] invoiceHolder = {new JTextField(12)};
    final JTextField invoice = invoiceHolder[0];
    final JTextField amount = new JTextField(12);
    if (movedFields) {
      field(form, "Amount", "amount", amount);
      field(form, renamedLabels ? "Invoice no." : "Invoice number", renamedComponents ? "invoiceNo" : "invoiceNumber", invoice);
    } else {
      field(form, renamedLabels ? "Invoice no." : "Invoice number", renamedComponents ? "invoiceNo" : "invoiceNumber", invoice);
      field(form, "Amount", "amount", amount);
    }
    field(form, "API secret", "apiSecret", new JPasswordField(12));
    final JComboBox<String> currency = new JComboBox<String>(new String[] {"EUR", "USD", "GBP"});
    currency.setName("currency");
    JLabel currencyLabel = new JLabel("Currency");
    currencyLabel.setLabelFor(currency);
    form.add(currencyLabel);
    form.add(currency);
    final JCheckBox urgent = new JCheckBox("Urgent");
    urgent.setName("urgent");
    form.add(new JLabel(""));
    form.add(urgent);

    final JLabel status = new JLabel("Ready");
    status.setName("status");
    final JLabel selection = new JLabel("Nothing selected");
    selection.setName("selection");

    JButton submit = new JButton(renamedLabels ? "Send Invoice" : "Submit Invoice");
    submit.setName(renamedComponents ? "send" : "submit");
    submit.addActionListener(
        new ActionListener() {
          public void actionPerformed(ActionEvent e) {
            status.setText(
                "Submitted " + invoiceHolder[0].getText() + " for " + amount.getText() + " " + currency.getSelectedItem()
                    + (urgent.isSelected() ? " (urgent)" : ""));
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

    // Replaces the invoice field with a new component in the same place: refs to the old one become stale.
    final JPanel formRef = form;
    final String invoiceName = renamedComponents ? "invoiceNo" : "invoiceNumber";
    JButton reload = new JButton("Reload form");
    reload.setName("reload");
    reload.addActionListener(
        new ActionListener() {
          public void actionPerformed(ActionEvent e) {
            JTextField old = invoiceHolder[0];
            int index = formRef.getComponentZOrder(old);
            JTextField fresh = new JTextField(12);
            fresh.setName(invoiceName);
            for (Component c : formRef.getComponents()) {
              if (c instanceof JLabel && ((JLabel) c).getLabelFor() == old) ((JLabel) c).setLabelFor(fresh);
            }
            formRef.remove(old);
            formRef.add(fresh, index);
            invoiceHolder[0] = fresh;
            formRef.revalidate();
            formRef.repaint();
            status.setText("Reloaded");
          }
        });

    JPanel buttons = new JPanel(new FlowLayout(FlowLayout.LEFT));
    buttons.add(submit);
    buttons.add(reload);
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

    JTabbedPane tabs = new JTabbedPane();
    tabs.setName("details");
    JLabel summary = new JLabel("3 invoices, 1 overdue");
    summary.setName("summaryText");
    JLabel history = new JLabel("Last export: never");
    history.setName("historyText");
    tabs.addTab("Summary", summary);
    tabs.addTab("History", history);

    JMenuBar bar = new JMenuBar();
    JMenu file = new JMenu("File");
    file.setName("fileMenu");
    JMenuItem export = new JMenuItem("Export…");
    export.setName("export");
    export.addActionListener(
        new ActionListener() {
          public void actionPerformed(ActionEvent e) {
            status.setText("Exported");
          }
        });
    file.add(export);
    bar.add(file);
    frame.setJMenuBar(bar);

    JPanel content = new JPanel(new BorderLayout(6, 6));
    content.setBorder(BorderFactory.createEmptyBorder(8, 8, 8, 8));
    content.add(form, BorderLayout.NORTH);
    JPanel middle = new JPanel(new BorderLayout(6, 6));
    middle.add(buttons, BorderLayout.NORTH);
    middle.add(tabs, BorderLayout.CENTER);
    content.add(middle, BorderLayout.CENTER);
    content.add(data, BorderLayout.SOUTH);
    frame.setContentPane(content);
    frame.setSize(900, 680);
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
