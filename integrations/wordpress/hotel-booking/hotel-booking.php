<?php
/**
 * Plugin Name:       Hotel Booking
 * Description:       Booking widget of the hotel's online booking (hotel-hub): shortcode [hotel_booking key="…" lang="sr"] and the block "Hotel booking".
 * Version:           0.1.0
 * Requires at least: 6.1
 * Requires PHP:      7.4
 * Author:            Ald1n
 * Author URI:        https://ald1n.com
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       hotel-booking
 *
 * @package HotelBooking
 * @author  Ald1n <https://ald1n.com>
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const HOTEL_BOOKING_OPTION = 'hotel_booking_hub_url';

/**
 * The hub's public address from the settings (HUB_PUBLIC_URL, e.g. https://booking.example.com), without a trailing slash.
 */
function hotel_booking_hub_url() {
	return untrailingslashit( (string) get_option( HOTEL_BOOKING_OPTION, '' ) );
}

/**
 * The widget's placeholder: a div that widget.js turns into the booking page's iframe.
 *
 * @param string $key  The hotel's public key (from the hotel's online booking settings).
 * @param string $lang Two-letter language of the booking page.
 * @return string HTML, every value escaped.
 */
function hotel_booking_render( $key, $lang ) {
	$hub = hotel_booking_hub_url();
	$key = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) $key );
	$lang = preg_match( '/^[a-z]{2}$/', (string) $lang ) ? $lang : 'sr';
	if ( '' === $hub || '' === $key ) {
		return '';
	}
	wp_enqueue_script( 'hotel-booking-widget', esc_url_raw( $hub . '/widget.js' ), array(), '0.1.0', array( 'in_footer' => true, 'strategy' => 'async' ) );
	return '<div class="hotel-booking" data-hotel-booking data-key="' . esc_attr( $key ) . '" data-lang="' . esc_attr( $lang ) . '"></div>';
}

/**
 * Shortcode [hotel_booking key="…" lang="sr"].
 *
 * @param array|string $atts Shortcode attributes.
 * @return string
 */
function hotel_booking_shortcode( $atts ) {
	$atts = shortcode_atts( array( 'key' => '', 'lang' => 'sr' ), $atts, 'hotel_booking' );
	return hotel_booking_render( sanitize_text_field( $atts['key'] ), sanitize_key( $atts['lang'] ) );
}
add_shortcode( 'hotel_booking', 'hotel_booking_shortcode' );

/**
 * The block hotel-booking/widget: rendered on the server, like the shortcode.
 */
function hotel_booking_register_block() {
	wp_register_script(
		'hotel-booking-block',
		plugins_url( 'block.js', __FILE__ ),
		array( 'wp-blocks', 'wp-element', 'wp-components', 'wp-block-editor', 'wp-i18n' ),
		'0.1.0',
		true
	);
	register_block_type(
		__DIR__ . '/block.json',
		array(
			'render_callback' => function ( $attributes ) {
				$key  = isset( $attributes['key'] ) ? sanitize_text_field( $attributes['key'] ) : '';
				$lang = isset( $attributes['lang'] ) ? sanitize_key( $attributes['lang'] ) : 'sr';
				return hotel_booking_render( $key, $lang );
			},
		)
	);
}
add_action( 'init', 'hotel_booking_register_block' );

/**
 * Settings → Hotel Booking: the hub's address.
 */
function hotel_booking_register_setting() {
	register_setting(
		'hotel_booking',
		HOTEL_BOOKING_OPTION,
		array(
			'type'              => 'string',
			'sanitize_callback' => 'hotel_booking_sanitize_url',
			'default'           => '',
		)
	);
}
add_action( 'admin_init', 'hotel_booking_register_setting' );

/**
 * Only an http(s) address is kept.
 *
 * @param mixed $value Submitted value.
 * @return string
 */
function hotel_booking_sanitize_url( $value ) {
	$url = esc_url_raw( trim( (string) $value ), array( 'https', 'http' ) );
	return untrailingslashit( $url );
}

function hotel_booking_settings_menu() {
	add_options_page( 'Hotel Booking', 'Hotel Booking', 'manage_options', 'hotel-booking', 'hotel_booking_settings_page' );
}
add_action( 'admin_menu', 'hotel_booking_settings_menu' );

function hotel_booking_settings_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	?>
	<div class="wrap">
		<h1><?php echo esc_html( get_admin_page_title() ); ?></h1>
		<form action="<?php echo esc_url( admin_url( 'options.php' ) ); ?>" method="post">
			<?php settings_fields( 'hotel_booking' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="hotel-booking-hub-url"><?php echo esc_html__( 'Booking address (hub)', 'hotel-booking' ); ?></label></th>
					<td>
						<input type="url" class="regular-text" id="hotel-booking-hub-url" name="<?php echo esc_attr( HOTEL_BOOKING_OPTION ); ?>" value="<?php echo esc_attr( hotel_booking_hub_url() ); ?>" placeholder="https://booking.example.com">
						<p class="description"><?php echo esc_html__( 'The address of the booking pages, as your hotel software shows it. Then add [hotel_booking key="…"] or the "Hotel booking" block to a page.', 'hotel-booking' ); ?></p>
					</td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
	</div>
	<?php
}
