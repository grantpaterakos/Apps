import cairocffi as cairo, sys, math
out = sys.argv[1]
def icon(size, path):
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size); c = cairo.Context(s)
    c.set_source_rgb(0x6b/255, 0x1f/255, 0x2e/255); c.rectangle(0,0,size,size); c.fill()
    k = size/512; c.scale(k,k)
    # glass bowl
    c.set_source_rgb(0.98,0.95,0.92); c.set_line_width(18); c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.move_to(176,128); c.line_to(336,128); c.curve_to(346,230,316,292,256,296); c.curve_to(196,292,166,230,176,128); c.close_path(); c.stroke()
    # wine inside
    c.set_source_rgb(0.86,0.55,0.55)
    c.move_to(184,196); c.line_to(328,196); c.curve_to(322,252,296,280,256,282); c.curve_to(216,280,190,252,184,196); c.close_path(); c.fill()
    c.set_source_rgb(0.98,0.95,0.92)
    c.move_to(256,298); c.line_to(256,384); c.stroke(); c.move_to(206,388); c.line_to(306,388); c.stroke()
    s.write_to_png(path)
icon(192, out+"/icon-192.png"); icon(512, out+"/icon-512.png"); icon(180, out+"/apple-touch-icon.png")
