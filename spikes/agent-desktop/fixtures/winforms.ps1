# WinForms fixture for spike G-S01 (Windows). Opens a window titled "Taskwright Fixture" with:
#   - a text box named "Vendor"
#   - a "Post" button that sets the status label to "Posted: <vendor>"
#   - an "Exit" button
# The status label has no accessible name, so UI Automation exposes its text as its name.
# The window closes itself after 5 minutes, so a failed run can never leave it behind.

Add-Type -AssemblyName System.Windows.Forms

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Taskwright Fixture'
$form.Width = 420
$form.Height = 220

$vendor = New-Object System.Windows.Forms.TextBox
$vendor.Name = 'Vendor'
$vendor.AccessibleName = 'Vendor'
$vendor.Location = New-Object System.Drawing.Point(20, 20)
$vendor.Width = 250

$post = New-Object System.Windows.Forms.Button
$post.Text = 'Post'
$post.Location = New-Object System.Drawing.Point(290, 18)

$status = New-Object System.Windows.Forms.Label
$status.Name = 'Status'
$status.Text = 'Ready'
$status.Location = New-Object System.Drawing.Point(20, 70)
$status.Width = 360

$exit = New-Object System.Windows.Forms.Button
$exit.Text = 'Exit'
$exit.Location = New-Object System.Drawing.Point(290, 110)

$post.Add_Click({ $status.Text = 'Posted: ' + $vendor.Text })
$exit.Add_Click({ $form.Close() })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 300000
$timer.Add_Tick({ $form.Close() })
$timer.Start()

$form.Controls.AddRange(@($vendor, $post, $status, $exit))
[void]$form.ShowDialog()
