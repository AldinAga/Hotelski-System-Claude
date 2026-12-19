=== Hotel Booking ===
Contributors: ald1n
Tags: hotel, booking, reservations, widget
Requires at least: 6.1
Tested up to: 6.7
Requires PHP: 7.4
Stable tag: 0.1.0
License: GPL-2.0-or-later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

The booking widget of the hotel's online booking: dates, prices and the booking request, right on the hotel's WordPress site.

== Description ==

The plugin places the hotel's booking page (served by hotel-hub) on a WordPress page as an iframe that sizes itself to its content. It stores no guest data: the guest's request goes from the iframe to the hub.

* Shortcode: `[hotel_booking key="<public key>" lang="sr"]`
* Block: "Hotel booking" (hotel-booking/widget)

== Installation ==

1. Upload the `hotel-booking` folder to `/wp-content/plugins/` and activate the plugin.
2. Settings → Hotel Booking: enter the address of the booking pages (for example `https://booking.example.com`).
3. In the hotel software, under online booking settings, copy the public key and add this site's address (for example `https://www.your-hotel.rs`) to the allowed addresses. Without it the browser refuses to show the widget.
4. Add the shortcode or the block to a page.

== Changelog ==

= 0.1.0 =
* First version: shortcode, block and settings page.
