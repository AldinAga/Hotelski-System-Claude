/**
 * Editor side of the block hotel-booking/widget. No build step: plain
 * wp.* globals. The page shows the widget through render_callback (PHP), so
 * save() stores only the attributes.
 *
 * @author Ald1n <https://ald1n.com>
 */
( function ( wp ) {
	var el = wp.element.createElement;
	var __ = wp.i18n.__;
	var InspectorControls = wp.blockEditor.InspectorControls;
	var useBlockProps = wp.blockEditor.useBlockProps;
	var PanelBody = wp.components.PanelBody;
	var TextControl = wp.components.TextControl;
	var SelectControl = wp.components.SelectControl;
	var Placeholder = wp.components.Placeholder;

	wp.blocks.registerBlockType( 'hotel-booking/widget', {
		edit: function ( props ) {
			var a = props.attributes;
			return el(
				'div',
				useBlockProps(),
				el(
					InspectorControls,
					null,
					el(
						PanelBody,
						{ title: __( 'Booking widget', 'hotel-booking' ) },
						el( TextControl, {
							label: __( 'Public key', 'hotel-booking' ),
							help: __( 'From the online booking settings of your hotel software.', 'hotel-booking' ),
							value: a.key,
							onChange: function ( v ) {
								props.setAttributes( { key: v.replace( /[^A-Za-z0-9_-]/g, '' ) } );
							},
						} ),
						el( SelectControl, {
							label: __( 'Language', 'hotel-booking' ),
							value: a.lang,
							options: [
								{ label: 'Srpski', value: 'sr' },
								{ label: 'English', value: 'en' },
							],
							onChange: function ( v ) {
								props.setAttributes( { lang: v } );
							},
						} )
					)
				),
				el( Placeholder, {
					icon: 'calendar-alt',
					label: __( 'Hotel booking', 'hotel-booking' ),
					instructions: a.key
						? __( 'The booking widget is shown here on the published page.', 'hotel-booking' )
						: __( 'Enter the public key in the block settings.', 'hotel-booking' ),
				} )
			);
		},
		save: function () {
			return null;
		},
	} );
} )( window.wp );
