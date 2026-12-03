# Okmok

[Open the interactive website](https://geopan93.github.io/okmok-website/)

An interactive research website for Okmok volcano, with GNSS observations, InSAR comparisons, and supplied chamber and failure displays. This is the approved December 3, 2026 publication snapshot.

The site includes 348 observed InSAR maps and 333 model/residual pairs across Tracks 44, 95, and 168. Residuals are Observation minus EnKF; maps share a -500 to +500 mm color scale. GNSS and InSAR retain separate archived run identities.

Click **Chamber** to open the associated acquisition and failure display. The default July 2019 failure snapshot is linked to Track 44 on August 7, 2019; April 2018 is linked to April 14, 2018. A supported current selection is retained. Other dates do not inherit failure results.

All required display assets and the saved design are included. `release-manifest.json` records SHA-256 checksums for the frozen website files. Raw research archives and the local editor are retained in the separate local research project. This publication does not represent a new scientific inversion or a forecast.

To use a downloaded copy, extract the entire ZIP and double-click **Start Website.command** on macOS, or **Start Website.bat** on Windows with Python 3 installed. Keep the launcher window open while browsing. Do not open `index.html` directly: browser security blocks its data loading over `file://`.

The frozen HTML includes the approved text and hidden-element settings immediately, including before JavaScript finishes loading.
