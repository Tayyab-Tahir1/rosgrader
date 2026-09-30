"""Message names of common ROS 2 interface packages, used to resolve `from <pkg>.msg import *`."""

from __future__ import annotations

KNOWN_MSGS: dict[str, frozenset[str]] = {
    "geometry_msgs": frozenset({
        "Accel", "AccelStamped", "AccelWithCovariance", "AccelWithCovarianceStamped", "Inertia", "InertiaStamped",
        "Point", "Point32", "PointStamped", "Polygon", "PolygonStamped", "Pose", "Pose2D", "PoseArray",
        "PoseStamped", "PoseWithCovariance", "PoseWithCovarianceStamped", "Quaternion", "QuaternionStamped",
        "Transform", "TransformStamped", "Twist", "TwistStamped", "TwistWithCovariance",
        "TwistWithCovarianceStamped", "Vector3", "Vector3Stamped", "Wrench", "WrenchStamped"}),
    "std_msgs": frozenset({
        "Bool", "Byte", "ByteMultiArray", "Char", "ColorRGBA", "Empty", "Float32", "Float32MultiArray", "Float64",
        "Float64MultiArray", "Header", "Int16", "Int16MultiArray", "Int32", "Int32MultiArray", "Int64",
        "Int64MultiArray", "Int8", "Int8MultiArray", "MultiArrayDimension", "MultiArrayLayout", "String",
        "UInt16", "UInt16MultiArray", "UInt32", "UInt32MultiArray", "UInt64", "UInt64MultiArray", "UInt8",
        "UInt8MultiArray"}),
    "visualization_msgs": frozenset({
        "ImageMarker", "InteractiveMarker", "InteractiveMarkerControl", "InteractiveMarkerFeedback",
        "InteractiveMarkerInit", "InteractiveMarkerPose", "InteractiveMarkerUpdate", "Marker", "MarkerArray",
        "MenuEntry", "MeshFile", "UVCoordinate"}),
    "nav_msgs": frozenset({"GridCells", "MapMetaData", "OccupancyGrid", "Odometry", "Path"}),
    "sensor_msgs": frozenset({
        "BatteryState", "CameraInfo", "Image", "Imu", "JointState", "Joy", "LaserScan", "PointCloud2", "Range",
        "Temperature"}),
}


def package_of(module: str) -> str:
    """`geometry_msgs.msg` -> `geometry_msgs`."""
    return module.split(".")[0]
